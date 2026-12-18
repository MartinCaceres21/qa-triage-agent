// Records a QA's decision on a triage report, in labels/decisions.jsonl.
// Usage:
//   node triage/decide.ts --report <triage-report.json> --bug <n> --decision approved|rejected|needs_info --reason "<why>"
//   node triage/decide.ts --report <triage-report.json> --test <testId> --category <correct category> --reason "<why>"
import { parseArgs } from "node:util";
import { appendDecision, bugAt, decisionsFile, draftId, readReport, type Decision } from "./decisions.ts";
import type { Category } from "./validate.ts";

const CATEGORIES: Category[] = ["product_bug", "flaky_test", "environment", "broken_test"];
const BUG_DECISIONS = ["approved", "rejected", "needs_info"] as const;

const { values } = parseArgs({
  options: { report: { type: "string" }, bug: { type: "string" }, decision: { type: "string" }, test: { type: "string" }, category: { type: "string" }, reason: { type: "string" } },
});

function usage(message: string): never {
  console.error(`decide: ${message}`);
  process.exit(1);
}

if (!values.report) usage("--report is required");
// A rejection with no reason cannot become an eval case: nobody knows what the right answer was.
if (!values.reason?.trim()) usage("--reason is required");
const report = readReport(values.report);
const decidedAt = new Date().toISOString();
let decision: Decision;

if (values.bug) {
  const bug = bugAt(report, Number(values.bug));
  if (!BUG_DECISIONS.includes(values.decision as (typeof BUG_DECISIONS)[number])) usage(`--decision must be one of ${BUG_DECISIONS.join(", ")}`);
  decision = {
    kind: "bug",
    decidedAt,
    report: values.report,
    draftId: draftId(bug),
    tests: bug.tests,
    score: bug.score,
    rootCause: bug.rootCause,
    decision: values.decision as (typeof BUG_DECISIONS)[number],
    reason: values.reason,
  };
} else if (values.test) {
  const item = report.triage.items.find((i) => i.testId === values.test);
  if (!item) usage(`${values.test} is not in the report`);
  if (!CATEGORIES.includes(values.category as Category)) usage(`--category must be one of ${CATEGORIES.join(", ")}`);
  decision = { kind: "category", decidedAt, report: values.report, testId: item.testId, predicted: item.category, correct: values.category as Category, reason: values.reason };
} else {
  usage("give --bug <n> or --test <testId>");
}

appendDecision(decision);
console.log(`Recorded in ${decisionsFile()}: ${JSON.stringify(decision)}`);
