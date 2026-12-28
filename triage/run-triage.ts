// Two-stage triage. The code decides when each stage runs; each stage is a fresh agent with a clean context.
//   1. Triage: classify every failing test (all failures, quick).
//   2. Bug analysis: only for product_bug, following the bug-analysis skill (deep, with root cause and score).
// Usage: node triage/run-triage.ts [--workdir <dir>] [--mock <dir with recorded agent outputs>] [--collect-only]
//   --mock   reads each stage's output from a folder instead of calling the model: the eval's recorded outputs,
//            or the outputs a session saved in artifacts/session/ (--from is the same option, for that use).
//   --collect-only  writes artifacts/failures.json and stops: the first step of a session.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { collectFailures, type PwReport } from "./collect.ts";
import { runClaude } from "./claude.ts";
import { checkKnownBugs, validateBugAnalysis, validateTriage, type BugAnalysis, type Triage } from "./validate.ts";
import { trackerFromEnv, type Bug } from "../tracker/backend.ts";
import { groupByRootCause } from "./group.ts";
import { saveTrace } from "./trace.ts";
import { writeTracesPage } from "./trace-view.ts";

const HERE = import.meta.dirname;
const ROOT = resolve(HERE, "..");

const { values } = parseArgs({ options: { workdir: { type: "string" }, mock: { type: "string" }, from: { type: "string" }, "collect-only": { type: "boolean" } } });
const workdir = resolve(values.workdir ?? process.cwd());
const recorded = values.mock ?? values.from;
const mockDir = recorded ? resolve(recorded) : undefined;
const artifacts = join(workdir, "artifacts");

const slug = (testId: string) => testId.replace(/[^a-zA-Z0-9]+/g, "-");
const mockFile = (name: string) => (mockDir ? join(mockDir, `${name}.json`) : undefined);

function fail(stage: string, errors: string[]): never {
  console.error(`\n✗ ${stage}: the agent's output did not pass validation`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

// Collect
const report = JSON.parse(readFileSync(join(artifacts, "results.json"), "utf8")) as PwReport;
const failures = collectFailures(report);
writeFileSync(join(artifacts, "failures.json"), JSON.stringify(failures, null, 2));
if (failures.length === 0) {
  console.log("No failing tests. Nothing to triage.");
  process.exit(0);
}
if (!existsSync(join(artifacts, "app.log"))) writeFileSync(join(artifacts, "app.log"), "");
if (values["collect-only"]) {
  // A session starts clean: outputs left from an earlier session must not end up in this report.
  rmSync(join(artifacts, "session"), { recursive: true, force: true });
  console.log(`${failures.length} failing test(s) written to ${join(artifacts, "failures.json")}`);
  process.exit(0);
}
console.log(`Triage of ${failures.length} failing test(s)...`);

// The agents can read everything in the workdir, so a stage's trace is written only after the last stage has
// run: the next one would find the previous answers there. The exit handler covers a run that fails halfway.
const tracesDir = join(artifacts, "traces");
if (!mockDir) rmSync(tracesDir, { recursive: true, force: true });
const traces: string[] = [];
const pendingTraces: { sessionId?: string; name: string }[] = [];
const saveTraces = () => {
  mkdirSync(tracesDir, { recursive: true });
  for (const { sessionId, name } of pendingTraces.splice(0)) {
    if (saveTrace(sessionId, join(tracesDir, `${name}.jsonl`))) traces.push(`traces/${name}.jsonl`);
  }
};
process.on("exit", saveTraces);

// Stage 1: triage
// The same procedure a session's failure-triager subagent preloads. The frontmatter is for Claude Code, not for the model.
const triagePrompt = readFileSync(join(ROOT, ".claude", "skills", "failure-triage", "SKILL.md"), "utf8").replace(/^---\n[\s\S]*?\n---\n\n/, "");
const stage1 = runClaude({
  prompt: `${triagePrompt}\n\nClassify the failing tests in artifacts/failures.json.`,
  schemaFile: join(HERE, "schemas", "triage.schema.json"),
  cwd: workdir,
  mockFile: mockFile("triage"),
});
pendingTraces.push({ sessionId: stage1.sessionId, name: "1-triage" });
const triage = stage1.data as Triage;
const models = new Set(stage1.models);
const triageErrors = validateTriage(triage, failures);
if (triageErrors.length) fail("triage", triageErrors);

// Stage 2: bug analysis, only for product_bug
const analyses: BugAnalysis[] = [];
for (const item of triage.items.filter((i) => i.category === "product_bug")) {
  console.log(`Analyzing possible bug: ${item.testId}`);
  const stage2 = runClaude({
    prompt: `Analyze the failing test ${item.testId}. Follow the bug-analysis procedure in your instructions. The triage stage said: "${item.evidence}"`,
    schemaFile: join(HERE, "schemas", "bug-analysis.schema.json"),
    cwd: workdir,
    appendSystemPromptFile: join(ROOT, ".claude", "skills", "bug-analysis", "SKILL.md"),
    mockFile: mockFile(`bug-analysis-${slug(item.testId)}`),
  });
  for (const m of stage2.models) models.add(m);
  pendingTraces.push({ sessionId: stage2.sessionId, name: `2-bug-analysis-${slug(item.testId)}` });
  const analysis = stage2.data as BugAnalysis;
  const errors = validateBugAnalysis(analysis);
  if (errors.length) fail(`bug analysis of ${item.testId}`, errors);
  analyses.push(analysis);
}

saveTraces();

// Every known bug the analyses cite must exist in the tracker.
const known = await checkKnownBugs(analyses, trackerFromEnv());
if (known.errors.length) fail("known bugs", known.errors);

// An open known bug means "update that ticket"; a fixed one means a regression. Decided here, not by the model.
const knownLabel = (id: string | null) => {
  const bug: Bug | undefined = id ? known.bugs.get(id) : undefined;
  if (!bug) return "";
  return bug.status === "open" ? `[Matches open ${bug.id}: update it, do not file a new bug] ` : `[Regression of fixed ${bug.id}] `;
};

// Report: proposed bugs grouped by root cause first, then the per-test detail.
const bugs = groupByRootCause(analyses);
const questions = analyses.filter((a) => a.nextStep === "ask_question");
const reconsidered = analyses.filter((a) => a.nextStep === "reconsider");
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");

writeFileSync(join(artifacts, "triage-report.json"), JSON.stringify({ triage, bugs, analyses, models: [...models].sort(), traces }, null, 2));
if (traces.length) console.log(`Traces: ${writeTracesPage(tracesDir)}`);
const lines = [
  "# Triage report",
  "",
  "| Test | Category | Confidence | Evidence |",
  "|---|---|---|---|",
  ...triage.items.map((i) => `| ${i.testId} | ${i.category} | ${i.confidence}/10 | ${cell(i.evidence)} |`),
  "",
  `## Proposed bugs (${bugs.length}) · each needs a QA's OK before it is reported`,
  "",
  ...bugs.flatMap((b, n) => [
    `### ${n + 1}. ${knownLabel(b.relatedKnownBug)}${b.draft.title} (${b.draft.severity}, score ${b.score}/10)`,
    "",
    b.rootCause ? `**Root cause:** \`${b.rootCause.file}:${b.rootCause.line}\`. ${b.rootCause.explanation}` : "**Root cause:** not found.",
    "",
    `**Affected tests (${b.tests.length}):** ${b.tests.map((t) => `\`${t}\``).join(", ")}`,
    "",
    `**Expected:** ${b.draft.expected}`,
    "",
    `**Actual:** ${b.draft.actual}`,
    "",
    "**Steps:**",
    ...b.draft.steps.map((step, i) => `${i + 1}. ${step}`),
    "",
    b.relatedKnownBug ? `**Related known bug:** ${b.relatedKnownBug} (${known.bugs.get(b.relatedKnownBug)?.status}): ${known.bugs.get(b.relatedKnownBug)?.title}` : "",
    "",
  ]),
  ...(questions.length ? ["## Questions for the team", "", ...questions.map((a) => `- \`${a.testId}\` (score ${a.score}/10): ${a.question}`), ""] : []),
  ...(reconsidered.length ? ["## Looked like bugs, but the evidence says otherwise", "", ...reconsidered.map((a) => `- \`${a.testId}\` (score ${a.score}/10): ${a.summary}`), ""] : []),
  ...(analyses.length ? ["## Analysis per test", ""] : []),
  ...analyses.flatMap((a) => [
    `### ${a.testId} · score ${a.score}/10 · ${a.nextStep}`,
    "",
    a.summary,
    "",
    ...a.evidence.map((e) => `- ${e}`),
    "",
  ]),
];
writeFileSync(join(artifacts, "triage-report.md"), lines.filter((l, i, all) => !(l === "" && all[i - 1] === "")).join("\n"));
const summary = `${triage.items.length} failure(s), ${bugs.length} proposed bug(s), ${questions.length} question(s)`;
console.log(`\n✓ ${summary}. Report written to ${join(artifacts, "triage-report.md")}`);
