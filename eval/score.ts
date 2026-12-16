import type { BugAnalysis, Category } from "../triage/validate.ts";

// One category for every failure of the case, or one per test id when a case plants several faults.
export type Expected = Category | Record<string, Category>;

export type CaseResult = {
  caseId: string;
  run: number;
  expected: Expected;
  predictions: { testId: string; category: Category }[];
  analyses?: Pick<BugAnalysis, "testId" | "score" | "nextStep" | "relatedKnownBug">[];
  // The open bug the analysis must link to, so nobody files a duplicate.
  expectedKnownBug?: string;
  // Models Claude Code reported for this run. Empty with --mock.
  models?: string[];
  // Folder with the agent's steps for this run, relative to eval/results. Absent with --mock.
  traces?: string;
  error?: string;
};

// null: the test was not expected to fail in this case, so any category is wrong.
export function expectedFor(expected: Expected, testId: string): Category | null {
  return typeof expected === "string" ? expected : (expected[testId] ?? null);
}

export function score(results: CaseResult[]) {
  const perCase = results.map((r) => {
    const judged = r.predictions.map((p) => ({ ...p, expected: expectedFor(r.expected, p.testId) }));
    const correct = judged.filter((p) => p.category === p.expected).length;
    const knownBugLinked = r.expectedKnownBug
      ? (r.analyses ?? []).some((a) => a.relatedKnownBug?.includes(r.expectedKnownBug as string))
      : undefined;
    return {
      caseId: r.caseId,
      run: r.run,
      expected: r.expected,
      correct,
      total: judged.length,
      wrong: judged.filter((p) => p.category !== p.expected),
      knownBugLinked,
      // A run counts as right only if every failure is right and nothing else was missed.
      allRight: !r.error && judged.length > 0 && correct === judged.length && knownBugLinked !== false,
      error: r.error,
    };
  });

  const wrong = perCase.flatMap((c) => c.wrong.map((w) => ({ caseId: c.caseId, run: c.run, testId: w.testId, expected: w.expected, predicted: w.category })));
  const failures = perCase.reduce((n, c) => n + c.total, 0);
  const correct = perCase.reduce((n, c) => n + c.correct, 0);

  const bugs = results.flatMap((r) => r.predictions
    .filter((p) => expectedFor(r.expected, p.testId) === "product_bug")
    .map((p) => ({ caseId: r.caseId, run: r.run, testId: p.testId, predicted: p.category })));
  const bugsCaught = bugs.filter((p) => p.predicted === "product_bug").length;

  // The model is not deterministic: a case is reliable only if it comes out right in every run.
  const byCase = [...new Set(perCase.map((c) => c.caseId))].map((caseId) => {
    const runs = perCase.filter((c) => c.caseId === caseId);
    return { caseId, runs: runs.length, runsAllRight: runs.filter((c) => c.allRight).length };
  });

  return {
    failures,
    correct,
    accuracy: failures ? correct / failures : 0,
    // The number that matters most in a fintech: how many real bugs the agent did not let through.
    productBugRecall: bugs.length ? bugsCaught / bugs.length : null,
    missedBugs: bugs.filter((p) => p.predicted !== "product_bug"),
    wrong,
    perCase,
    byCase,
  };
}
