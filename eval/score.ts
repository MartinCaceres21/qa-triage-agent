import type { Category } from "../triage/validate.ts";

export type CaseResult = {
  caseId: string;
  expected: Category;
  predictions: { testId: string; category: Category }[];
  error?: string;
};

export function score(results: CaseResult[]) {
  const perCase = results.map((r) => {
    const correct = r.predictions.filter((p) => p.category === r.expected).length;
    return {
      caseId: r.caseId,
      expected: r.expected,
      correct,
      total: r.predictions.length,
      wrong: r.predictions.filter((p) => p.category !== r.expected),
      error: r.error,
    };
  });

  const all = results.flatMap((r) => r.predictions.map((p) => ({ expected: r.expected, predicted: p.category, testId: p.testId, caseId: r.caseId })));
  const correct = all.filter((p) => p.expected === p.predicted).length;
  const bugs = all.filter((p) => p.expected === "product_bug");
  const bugsCaught = bugs.filter((p) => p.predicted === "product_bug").length;

  return {
    failures: all.length,
    correct,
    accuracy: all.length ? correct / all.length : 0,
    // The number that matters most in a fintech: how many real bugs the agent did not let through.
    productBugRecall: bugs.length ? bugsCaught / bugs.length : null,
    missedBugs: bugs.filter((p) => p.predicted !== "product_bug"),
    perCase,
  };
}
