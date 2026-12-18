// A QA's decisions on a triage report. They do two jobs: a bug is filed only with an approval recorded
// here (or a person dispatching the file-bug workflow), and each decision is a failure labeled by a person,
// the material for eval cases taken from real runs (ROADMAP step 5).
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ProposedBug } from "./group.ts";
import type { Category, BugAnalysis, Triage } from "./validate.ts";

export type Report = { triage: Triage; bugs: ProposedBug[]; analyses: BugAnalysis[]; models?: string[] };

export type Decision =
  | {
      kind: "bug";
      decidedAt: string;
      report: string;
      draftId: string;
      tests: string[];
      score: number;
      rootCause: ProposedBug["rootCause"];
      decision: "approved" | "rejected" | "needs_info";
      reason: string;
    }
  | {
      kind: "category";
      decidedAt: string;
      report: string;
      testId: string;
      predicted: Category;
      correct: Category;
      reason: string;
    };

export const decisionsFile = () => resolve(process.env.TRIAGE_DECISIONS ?? join(import.meta.dirname, "..", "labels", "decisions.jsonl"));

// The id changes if anything in the draft changes, so approving one draft never approves another.
export const draftId = (bug: ProposedBug) => createHash("sha256").update(JSON.stringify(bug)).digest("hex").slice(0, 12);

export const readReport = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Report;

export function bugAt(report: Report, n: number): ProposedBug {
  const bug = report.bugs[n - 1];
  if (!bug) throw new Error(`the report has ${report.bugs.length} proposed bug(s); there is no bug ${n}`);
  return bug;
}

export function readDecisions(file = decisionsFile()): Decision[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Decision);
}

export function appendDecision(d: Decision, file = decisionsFile()) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(d) + "\n");
}

// The last decision on a draft counts: a QA can change their mind.
export function isApproved(bug: ProposedBug, decisions: Decision[]): boolean {
  const id = draftId(bug);
  const last = decisions.filter((d) => d.kind === "bug" && d.draftId === id).at(-1);
  return last?.kind === "bug" && last.decision === "approved";
}

export function issueFor(bug: ProposedBug): { title: string; body: string } {
  const lines = [
    bug.rootCause ? `**Root cause:** \`${bug.rootCause.file}:${bug.rootCause.line}\`. ${bug.rootCause.explanation}` : "**Root cause:** not found.",
    "",
    `**Severity:** ${bug.draft.severity}`,
    "",
    "**Steps:**",
    ...bug.draft.steps.map((s, i) => `${i + 1}. ${s}`),
    "",
    `**Expected:** ${bug.draft.expected}`,
    "",
    `**Actual:** ${bug.draft.actual}`,
    "",
    `**Failing tests:** ${bug.tests.map((t) => `\`${t}\``).join(", ")}`,
    "",
    `_Drafted by the triage agent (score ${bug.score}/10, draft ${draftId(bug)}) and approved by a QA._`,
  ];
  return { title: bug.draft.title, body: lines.join("\n") };
}
