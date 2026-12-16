// Two-stage triage. The code decides when each stage runs; each stage is a fresh agent with a clean context.
//   1. Triage: classify every failing test (all failures, quick).
//   2. Bug analysis: only for product_bug, following the bug-analysis skill (deep, with root cause and score).
// Usage: node triage/run-triage.ts [--workdir <dir>] [--mock <dir with recorded agent outputs>]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const { values } = parseArgs({ options: { workdir: { type: "string" }, mock: { type: "string" } } });
const workdir = resolve(values.workdir ?? process.cwd());
const mockDir = values.mock ? resolve(values.mock) : undefined;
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
console.log(`Triage of ${failures.length} failing test(s)...`);

// Stage 1: triage
const triagePrompt = readFileSync(join(HERE, "prompts", "triage.md"), "utf8");
const stage1 = runClaude({
  prompt: `${triagePrompt}\n\nClassify the failing tests in artifacts/failures.json.`,
  schemaFile: join(HERE, "schemas", "triage.schema.json"),
  cwd: workdir,
  mockFile: mockFile("triage"),
});
const tracesDir = join(artifacts, "traces");
mkdirSync(tracesDir, { recursive: true });
const traces: string[] = [];
const keepTrace = (sessionId: string | undefined, name: string) => {
  const file = saveTrace(sessionId, join(tracesDir, `${name}.jsonl`));
  if (file) traces.push(`traces/${name}.jsonl`);
};
keepTrace(stage1.sessionId, "1-triage");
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
  keepTrace(stage2.sessionId, `2-bug-analysis-${slug(item.testId)}`);
  const analysis = stage2.data as BugAnalysis;
  const errors = validateBugAnalysis(analysis);
  if (errors.length) fail(`bug analysis of ${item.testId}`, errors);
  analyses.push(analysis);
}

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
