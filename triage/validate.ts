// Deterministic checks on what the agent returns. The agent proposes; these rules decide what is accepted.
import type { Failure } from "./collect.ts";
import type { Bug, Tracker } from "../tracker/backend.ts";

export type Category = "product_bug" | "flaky_test" | "environment" | "broken_test";
export type TriageItem = { testId: string; category: Category; confidence: number; evidence: string };
export type Triage = { items: TriageItem[] };

export type BugAnalysis = {
  testId: string;
  score: number;
  nextStep: "draft_bug" | "ask_question" | "reconsider";
  summary: string;
  evidence: string[];
  rootCause: { file: string; line: number; explanation: string } | null;
  relatedKnownBug: string | null;
  question?: string;
  bugDraft?: { title: string; steps: string[]; expected: string; actual: string; severity: string };
};

export function validateTriage(triage: Triage, failures: Failure[]): string[] {
  const errors: string[] = [];
  const expected = new Set(failures.map((f) => f.testId));
  const seen = new Map<string, number>();

  for (const item of triage.items) {
    seen.set(item.testId, (seen.get(item.testId) ?? 0) + 1);
    if (!expected.has(item.testId)) errors.push(`${item.testId}: not one of the failing tests`);
    if (!item.evidence.trim()) errors.push(`${item.testId}: no evidence`);

    const failure = failures.find((f) => f.testId === item.testId);
    if (failure && item.category === "flaky_test" && failure.passed === 0) {
      errors.push(`${item.testId}: classified as flaky_test but it never passed in this run`);
    }
  }
  for (const id of expected) {
    const count = seen.get(id) ?? 0;
    if (count === 0) errors.push(`${id}: failing test was not classified`);
    if (count > 1) errors.push(`${id}: classified ${count} times`);
  }
  return errors;
}

// The analysis may only cite a known bug that the tracker has: an invented id would send the QA to the
// wrong ticket, or hide a new bug behind one that does not exist. Returns the cited bugs, by id.
export async function checkKnownBugs(analyses: BugAnalysis[], tracker: Tracker): Promise<{ errors: string[]; bugs: Map<string, Bug> }> {
  const errors: string[] = [];
  const bugs = new Map<string, Bug>();
  for (const a of analyses) {
    if (a.relatedKnownBug === null) continue;
    const bug = await tracker.get(a.relatedKnownBug);
    if (bug) bugs.set(a.relatedKnownBug, bug);
    else errors.push(`${a.testId}: related known bug "${a.relatedKnownBug}" is not in the tracker`);
  }
  return { errors, bugs };
}

export function validateBugAnalysis(a: BugAnalysis): string[] {
  const errors: string[] = [];
  const range: Record<BugAnalysis["nextStep"], [number, number]> = { draft_bug: [8, 10], ask_question: [4, 7], reconsider: [1, 3] };
  const [min, max] = range[a.nextStep];

  if (a.score < min || a.score > max) errors.push(`${a.testId}: score ${a.score} does not match next step ${a.nextStep} (${min}-${max})`);
  if (a.score >= 7 && a.evidence.length === 0) errors.push(`${a.testId}: score ${a.score} without quoted evidence`);
  if (a.score >= 9 && a.rootCause === null) errors.push(`${a.testId}: score ${a.score} requires the root cause in the code`);
  if (a.nextStep === "draft_bug" && !a.bugDraft) errors.push(`${a.testId}: draft_bug without a bug draft`);
  if (a.nextStep === "ask_question" && !a.question?.trim()) errors.push(`${a.testId}: ask_question without the question`);
  return errors;
}
