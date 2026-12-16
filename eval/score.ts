import type { BugAnalysis, Category } from "../triage/validate.ts";
import type { RunMetrics } from "./trace-metrics.ts";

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
  // From the saved traces. Missing with --mock, or if Claude Code did not keep the session.
  metrics?: RunMetrics;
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
    const m = r.metrics;
    // A cited bug the tracker never returned in this run was not looked up: the model wrote it from memory.
    const citedWithoutLookup = m
      ? (r.analyses ?? []).filter((a) => a.relatedKnownBug && !m.bugsSeen.includes(a.relatedKnownBug)).map((a) => ({ testId: a.testId, bug: a.relatedKnownBug as string }))
      : [];
    const knownBugSearched = m && r.expectedKnownBug ? m.bugsFoundBySearch.includes(r.expectedKnownBug) : undefined;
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
      metrics: m,
      citedWithoutLookup,
      knownBugSearched,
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

  const measured = perCase.filter((c) => c.metrics && !c.error).map((c) => c.metrics as RunMetrics);
  const avg = (f: (m: RunMetrics) => number) => (measured.length ? Math.round(measured.reduce((n, m) => n + f(m), 0) / measured.length) : null);
  const searchedCases = perCase.filter((c) => c.knownBugSearched !== undefined);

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
    // Per run, over the runs that have traces. Tokens, not money: the price depends on the model and the plan.
    operation: {
      runs: measured.length,
      modelCalls: avg((m) => m.modelCalls),
      contextTokens: avg((m) => m.contextTokens),
      outputTokens: avg((m) => m.outputTokens),
      durationMs: avg((m) => m.durationMs),
      toolErrors: measured.reduce((n, m) => n + m.toolErrors, 0),
    },
    trajectory: {
      repeatedToolCalls: perCase.flatMap((c) => (c.metrics?.repeatedToolCalls ?? []).map((r) => ({ caseId: c.caseId, run: c.run, ...r }))),
      citedWithoutLookup: perCase.flatMap((c) => c.citedWithoutLookup.map((x) => ({ caseId: c.caseId, run: c.run, ...x }))),
    },
    // Separates the search from the answer: the known bug can be linked without search_bugs finding it.
    knownBugSearch: searchedCases.length ? { found: searchedCases.filter((c) => c.knownBugSearched).length, runs: searchedCases.length } : null,
  };
}
