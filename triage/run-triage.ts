// Two-stage triage. The code decides when each stage runs; each stage is a fresh agent with a clean context.
//   1. Triage: classify every failing test (all failures, quick).
//   2. Bug analysis: only for product_bug, following the bug-analysis skill (deep, with root cause and score).
// Usage: node triage/run-triage.ts [--workdir <dir>] [--mock <dir with recorded agent outputs>]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { collectFailures, type PwReport } from "./collect.ts";
import { runClaude } from "./claude.ts";
import { validateBugAnalysis, validateTriage, type BugAnalysis, type Triage } from "./validate.ts";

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
const triage = stage1.data as Triage;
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
  const analysis = stage2.data as BugAnalysis;
  const errors = validateBugAnalysis(analysis);
  if (errors.length) fail(`bug analysis of ${item.testId}`, errors);
  analyses.push(analysis);
}

// Report
writeFileSync(join(artifacts, "triage-report.json"), JSON.stringify({ triage, analyses }, null, 2));
const lines = [
  "# Triage report",
  "",
  "| Test | Category | Confidence | Evidence |",
  "|---|---|---|---|",
  ...triage.items.map((i) => `| ${i.testId} | ${i.category} | ${i.confidence}/10 | ${i.evidence.replace(/\|/g, "\\|").replace(/\n/g, " ")} |`),
  "",
  ...analyses.flatMap((a) => [
    `## ${a.testId} · score ${a.score}/10 · ${a.nextStep}`,
    "",
    a.summary,
    "",
    a.rootCause ? `**Root cause:** \`${a.rootCause.file}:${a.rootCause.line}\`. ${a.rootCause.explanation}` : "**Root cause:** not found.",
    a.relatedKnownBug ? `**Related known bug:** ${a.relatedKnownBug}` : "",
    a.question ? `**Question for the team:** ${a.question}` : "",
    a.bugDraft ? `**Bug draft (needs a QA's OK before it is reported):** ${a.bugDraft.title} (${a.bugDraft.severity})` : "",
    "",
  ]),
];
writeFileSync(join(artifacts, "triage-report.md"), lines.filter((l, i, all) => !(l === "" && all[i - 1] === "")).join("\n"));
console.log(`\n✓ Report written to ${join(artifacts, "triage-report.md")}`);
