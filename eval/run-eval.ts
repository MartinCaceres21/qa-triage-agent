// Runs the agent on failures we planted on purpose, so the right answer is known for each one.
// Usage: node eval/run-eval.ts [--case <id>]... [--mock]
//   --mock uses recorded agent outputs from eval/fixtures/mock/<case>/ (no model calls).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { score, type CaseResult } from "./score.ts";
import type { Category, Triage } from "../triage/validate.ts";

type Case = {
  id: string;
  description: string;
  expected: Category;
  fault: { file: string; from: string; to: string }[];
  env?: Record<string, string>;
  repeatEach?: number;
};

const ROOT = resolve(import.meta.dirname, "..");
const { values } = parseArgs({ options: { case: { type: "string", multiple: true }, mock: { type: "boolean", default: false } } });
const cases = (JSON.parse(readFileSync(join(ROOT, "eval", "cases.json"), "utf8")) as Case[]).filter((c) => !values.case || values.case.includes(c.id));

function applyFault(workdir: string, fault: Case["fault"]) {
  for (const { file, from, to } of fault) {
    const path = join(workdir, file);
    const source = readFileSync(path, "utf8");
    const count = source.split(from).length - 1;
    if (count !== 1) throw new Error(`fault "${from}" found ${count} times in ${file}, expected exactly 1`);
    writeFileSync(path, source.replace(from, to));
  }
}

const results: CaseResult[] = [];
for (const c of cases) {
  console.log(`\n=== ${c.id}: ${c.description}`);
  // The agent works on a copy with the fault applied. It never sees eval/, so it cannot read the answer.
  const workdir = mkdtempSync(join(tmpdir(), `triage-eval-${c.id}-`));
  for (const item of ["app", "tests", "docs", "playwright.config.ts", "package.json"]) cpSync(join(ROOT, item), join(workdir, item), { recursive: true });
  symlinkSync(join(ROOT, "node_modules"), join(workdir, "node_modules"));
  mkdirSync(join(workdir, "artifacts"));
  applyFault(workdir, c.fault);

  const repeat = c.repeatEach ? ["--repeat-each", String(c.repeatEach)] : [];
  spawnSync("npx", ["playwright", "test", "--workers=1", ...repeat], { cwd: workdir, env: { ...process.env, ...c.env }, stdio: "inherit" });

  const triageArgs = [join(ROOT, "triage", "run-triage.ts"), "--workdir", workdir];
  if (values.mock) triageArgs.push("--mock", join(ROOT, "eval", "fixtures", "mock", c.id));
  const triageRun = spawnSync("node", triageArgs, { stdio: "inherit" });

  const reportPath = join(workdir, "artifacts", "triage-report.json");
  if (triageRun.status !== 0 || !existsSync(reportPath)) {
    results.push({ caseId: c.id, expected: c.expected, predictions: [], error: "triage failed or produced no report (see output above)" });
    continue;
  }
  const { triage } = JSON.parse(readFileSync(reportPath, "utf8")) as { triage: Triage };
  results.push({ caseId: c.id, expected: c.expected, predictions: triage.items.map((i) => ({ testId: i.testId, category: i.category })) });
  console.log(`Workdir kept for inspection: ${workdir}`);
}

const summary = score(results);
console.log("\n=== Eval summary");
for (const c of summary.perCase) {
  console.log(`${c.error ? "!" : c.correct === c.total ? "✓" : "✗"} ${c.caseId.padEnd(20)} ${c.correct}/${c.total} as ${c.expected}${c.error ? `  (${c.error})` : ""}`);
  for (const w of c.wrong) console.log(`    ${w.testId} → ${w.category}`);
}
console.log(`\nAccuracy: ${summary.correct}/${summary.failures} (${(summary.accuracy * 100).toFixed(0)}%)`);
if (summary.productBugRecall !== null) console.log(`Product bugs caught: ${(summary.productBugRecall * 100).toFixed(0)}%`);
if (summary.missedBugs.length) console.log(`Missed bugs: ${summary.missedBugs.map((b) => `${b.caseId} ${b.testId} → ${b.predicted}`).join(", ")}`);

mkdirSync(join(ROOT, "eval", "results"), { recursive: true });
const out = join(ROOT, "eval", "results", `${new Date().toISOString().replace(/[:.]/g, "-")}${values.mock ? "-mock" : ""}.json`);
writeFileSync(out, JSON.stringify({ results, summary }, null, 2));
console.log(`Saved to ${out}`);
