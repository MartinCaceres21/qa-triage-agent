// Runs the agent on failures we planted on purpose, so the right answer is known for each one.
// Usage: node eval/run-eval.ts [--case <id>]... [--runs <n>] [--mock] [--dry-run]
//   --runs     runs every case n times, to see if the agent gets it right every time (default 1).
//   --mock     uses recorded agent outputs from eval/fixtures/mock/<case>/ (no model calls).
//   --dry-run  applies the fault and runs Playwright only: checks a new case fails as intended, no model calls.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { score, type CaseResult, type Expected } from "./score.ts";
import { readTraces, traceMetrics } from "./trace-metrics.ts";
import { collectFailures, type Failure, type PwReport } from "../triage/collect.ts";
import type { BugAnalysis, Triage } from "../triage/validate.ts";
import { MODEL } from "../triage/claude.ts";

type Case = {
  id: string;
  description: string;
  expected: Expected;
  expectedKnownBug?: string;
  fault: { file: string; from: string; to: string }[];
  env?: Record<string, string>;
  repeatEach?: number;
};

const ROOT = resolve(import.meta.dirname, "..");
const { values } = parseArgs({ options: {
  case: { type: "string", multiple: true },
  runs: { type: "string", default: "1" },
  mock: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
} });
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs must be a positive integer, got "${values.runs}"`);
const cases = (JSON.parse(readFileSync(join(ROOT, "eval", "cases.json"), "utf8")) as Case[]).filter((c) => !values.case || values.case.includes(c.id));
if (values.case) for (const id of values.case) if (!cases.some((c) => c.id === id)) throw new Error(`unknown case "${id}"`);

// Ties every result to the instructions that produced it: a score only compares with runs of the same version.
function agentVersion() {
  const git = (...args: string[]) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" }).stdout.trim();
  const claude = values.mock ? null : spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout.trim();
  return {
    commit: git("rev-parse", "--short", "HEAD"),
    instructionsChanged: git("status", "--porcelain", "--", "triage/prompts", "triage/schemas", ".claude/skills") !== "",
    claudeCode: claude,
    model: values.mock ? null : MODEL,
  };
}

function applyFault(workdir: string, fault: Case["fault"]) {
  for (const { file, from, to } of fault) {
    const path = join(workdir, file);
    const source = readFileSync(path, "utf8");
    const count = source.split(from).length - 1;
    if (count !== 1) throw new Error(`fault "${from}" found ${count} times in ${file}, expected exactly 1`);
    writeFileSync(path, source.replace(from, to));
  }
}

function flakyTestsThatDidNotFlake(expected: Expected, failures: Failure[]): string[] {
  const byTest = typeof expected === "string" ? null : Object.entries(expected).filter(([, c]) => c === "flaky_test").map(([t]) => t);
  if (byTest) return byTest.filter((t) => { const f = failures.find((x) => x.testId === t); return !f || f.passed === 0; });
  if (expected !== "flaky_test") return [];
  return failures.length ? failures.filter((f) => f.passed === 0).map((f) => f.testId) : ["no test failed"];
}

const describe =(expected: Expected) => (typeof expected === "string" ? expected : Object.entries(expected).map(([t, c]) => `${t}=${c}`).join(", "));

const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}${values.mock ? "-mock" : ""}`;
const resultsDir = join(ROOT, "eval", "results");
// The workdir lives in the system temp folder, which gets cleaned. The traces are copied out of it.
function keepTraces(workdir: string, caseId: string, run: number): string | undefined {
  const from = join(workdir, "artifacts", "traces");
  if (!existsSync(from) || !readdirSync(from).length) return undefined;
  const rel = join("traces", stamp, `${caseId}-run${run}`);
  cpSync(from, join(resultsDir, rel), { recursive: true });
  return rel;
}

const results: CaseResult[] = [];
for (let run = 1; run <= runs; run++) {
  for (const c of cases) {
    console.log(`\n=== ${c.id}${runs > 1 ? ` (run ${run}/${runs})` : ""}: ${c.description}`);
    // The agent works on a copy with the fault applied. It never sees eval/, so it cannot read the answer.
    const workdir = mkdtempSync(join(tmpdir(), `triage-eval-${c.id}-`));
    for (const item of ["app", "tests", "docs", "playwright.config.ts", "package.json"]) cpSync(join(ROOT, item), join(workdir, item), { recursive: true });
    symlinkSync(join(ROOT, "node_modules"), join(workdir, "node_modules"));
    mkdirSync(join(workdir, "artifacts"));
    applyFault(workdir, c.fault);

    const repeat = c.repeatEach ? ["--repeat-each", String(c.repeatEach)] : [];
    spawnSync("npx", ["playwright", "test", "--workers=1", ...repeat], { cwd: workdir, env: { ...process.env, ...c.env }, stdio: "inherit" });

    const failures = collectFailures(JSON.parse(readFileSync(join(workdir, "artifacts", "results.json"), "utf8")) as PwReport);
    if (values["dry-run"]) {
      console.log(`\nExpected: ${describe(c.expected)}. Failing tests:`);
      for (const f of failures) console.log(`  ${f.testId}  failed ${f.failed}, passed ${f.passed}  ${f.attempts.find((a) => a.error)?.error?.split("\n")[0] ?? ""}`);
      if (!failures.length) console.log("  none: the fault did not show up in this run");
      console.log(`Workdir: ${workdir}`);
      continue;
    }

    const base = { caseId: c.id, run, expected: c.expected, expectedKnownBug: c.expectedKnownBug };
    // A test is flaky only if it both passed and failed. If chance made it always pass or always fail,
    // this run cannot test that case: it is not scored and no model calls are spent on it.
    const notFlakyThisRun = flakyTestsThatDidNotFlake(c.expected, failures);
    if (notFlakyThisRun.length) {
      results.push({ ...base, predictions: [], error: `not flaky in this run, run it again: ${notFlakyThisRun.join(", ")}` });
      continue;
    }

    const triageArgs = [join(ROOT, "triage", "run-triage.ts"), "--workdir", workdir];
    if (values.mock) triageArgs.push("--mock", join(ROOT, "eval", "fixtures", "mock", c.id));
    const triageRun = spawnSync("node", triageArgs, { stdio: "inherit" });

    const reportPath = join(workdir, "artifacts", "triage-report.json");
    if (triageRun.status !== 0 || !existsSync(reportPath)) {
      const failuresPath = join(workdir, "artifacts", "failures.json");
      const noFailures = existsSync(failuresPath) && (JSON.parse(readFileSync(failuresPath, "utf8")) as unknown[]).length === 0;
      results.push({ ...base, predictions: [], error: noFailures ? "no test failed: the fault did not show up in this run" : "triage failed or produced no report (see output above)" });
      continue;
    }
    const { triage, analyses, models } = JSON.parse(readFileSync(reportPath, "utf8")) as { triage: Triage; analyses: BugAnalysis[]; models?: string[] };
    const traces = keepTraces(workdir, c.id, run);
    results.push({
      ...base,
      predictions: triage.items.map((i) => ({ testId: i.testId, category: i.category })),
      analyses: analyses.map(({ testId, score, nextStep, relatedKnownBug }) => ({ testId, score, nextStep, relatedKnownBug })),
      models: models ?? [],
      traces,
      metrics: traces ? traceMetrics(readTraces(join(resultsDir, traces))) : undefined,
    });
    console.log(`Workdir kept for inspection: ${workdir}`);
  }
}
if (values["dry-run"]) process.exit(0);

const summary = score(results);
console.log("\n=== Eval summary");
for (const c of summary.perCase) {
  const label = `${c.caseId}${runs > 1 ? ` #${c.run}` : ""}`;
  console.log(`${c.error ? "!" : c.allRight ? "✓" : "✗"} ${label.padEnd(24)} ${c.correct}/${c.total} as ${describe(c.expected)}${c.error ? `  (${c.error})` : ""}`);
  for (const w of c.wrong) console.log(`    ${w.testId} → ${w.category}${typeof c.expected === "string" ? "" : ` (expected ${w.expected ?? "no failure"})`}`);
  if (c.knownBugLinked === false) console.log("    the bug analysis did not link the known bug");
}
console.log(`\nAccuracy: ${summary.correct}/${summary.failures} (${(summary.accuracy * 100).toFixed(0)}%)`);
if (summary.productBugRecall !== null) console.log(`Product bugs caught: ${(summary.productBugRecall * 100).toFixed(0)}%`);
if (summary.missedBugs.length) console.log(`Missed bugs: ${summary.missedBugs.map((b) => `${b.caseId} ${b.testId} → ${b.predicted}`).join(", ")}`);
if (runs > 1) {
  console.log("\nRight in every run:");
  for (const b of summary.byCase) console.log(`  ${b.caseId.padEnd(22)} ${b.runsAllRight}/${b.runs}`);
}
const op = summary.operation;
if (op.runs) {
  console.log(`\nPer run (${op.runs} with traces): ${op.modelCalls} model calls, ${op.contextTokens} context tokens, ${op.outputTokens} output tokens, ${((op.durationMs ?? 0) / 1000).toFixed(0)} s. Tool errors: ${op.toolErrors}`);
  const t = summary.trajectory;
  if (t.repeatedToolCalls.length) console.log(`Repeated tool calls: ${t.repeatedToolCalls.map((r) => `${r.caseId} #${r.run} ${r.name}`).join(", ")}`);
  if (t.citedWithoutLookup.length) console.log(`Bugs cited without looking them up: ${t.citedWithoutLookup.map((x) => `${x.caseId} #${x.run} ${x.testId} → ${x.bug}`).join(", ")}`);
  if (summary.knownBugSearch) console.log(`search_bugs found the known bug: ${summary.knownBugSearch.found}/${summary.knownBugSearch.runs}`);
}

mkdirSync(resultsDir, { recursive: true });
const out = join(resultsDir, `${stamp}.json`);
writeFileSync(out, JSON.stringify({ runs, agentVersion: agentVersion(), results, summary }, null, 2));
console.log(`Saved to ${out}`);
