// Several failing tests often share one cause. Reporting one bug per test would file duplicates, so the
// bug drafts are grouped by the root cause the analysis found (file and line). Deterministic on purpose:
// the grouping rule is simple enough to read, and it does not depend on the model agreeing with itself.
import type { BugAnalysis } from "./validate.ts";

export type ProposedBug = {
  rootCause: BugAnalysis["rootCause"];
  score: number;
  tests: string[];
  draft: NonNullable<BugAnalysis["bugDraft"]>;
  relatedKnownBug: string | null;
};

export function groupByRootCause(analyses: BugAnalysis[]): ProposedBug[] {
  const groups = new Map<string, BugAnalysis[]>();
  for (const a of analyses) {
    if (a.nextStep !== "draft_bug" || !a.bugDraft) continue;
    // Without a root cause there is nothing safe to group by, so the draft stays on its own.
    const key = a.rootCause ? `${a.rootCause.file}:${a.rootCause.line}` : `test:${a.testId}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }

  return [...groups.values()].map((group) => {
    // The draft comes from the analysis with the most confidence; the rest add their tests to it.
    const best = group.reduce((top, a) => (a.score > top.score ? a : top));
    return {
      rootCause: best.rootCause,
      score: best.score,
      tests: group.map((a) => a.testId),
      draft: best.bugDraft as NonNullable<BugAnalysis["bugDraft"]>,
      relatedKnownBug: group.find((a) => a.relatedKnownBug)?.relatedKnownBug ?? null,
    };
  });
}
