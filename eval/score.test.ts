import { test } from "node:test";
import assert from "node:assert/strict";
import { expectedFor, score } from "./score.ts";

const summary = score([
  { caseId: "fee-bug", run: 1, expected: "product_bug", predictions: [
    { testId: "ui:8", category: "product_bug" },
    { testId: "api:5", category: "broken_test" },
  ] },
  { caseId: "rate-down", run: 1, expected: "environment", predictions: [{ testId: "ui:8", category: "environment" }] },
]);

test("accuracy counts every classified failure", () => {
  assert.equal(summary.correct, 2);
  assert.equal(summary.failures, 3);
});

test("product bug recall only looks at failures that were real bugs", () => {
  assert.equal(summary.productBugRecall, 0.5);
  assert.deepEqual(summary.missedBugs.map((b) => b.testId), ["api:5"]);
});

test("recall is null when the eval has no product bugs", () => {
  assert.equal(score([]).productBugRecall, null);
});

test("a case with several faults expects a category per test", () => {
  const expected = { "api:19": "product_bug", "ui:8": "flaky_test" } as const;
  assert.equal(expectedFor(expected, "ui:8"), "flaky_test");
  assert.equal(expectedFor(expected, "ui:16"), null);

  const s = score([{ caseId: "mixed", run: 1, expected, predictions: [
    { testId: "api:19", category: "product_bug" },
    { testId: "ui:8", category: "product_bug" },
    { testId: "ui:16", category: "environment" },
  ] }]);
  assert.equal(s.correct, 1);
  assert.deepEqual(s.wrong.map((w) => [w.testId, w.expected]), [["ui:8", "flaky_test"], ["ui:16", null]]);
  assert.equal(s.productBugRecall, 1);
});

test("a run is not right if the analysis does not link the expected known bug", () => {
  const base = { caseId: "known", expected: "product_bug" as const, expectedKnownBug: "BUG-12", predictions: [{ testId: "ui:8", category: "product_bug" as const }] };
  const s = score([
    { ...base, run: 1, analyses: [{ testId: "ui:8", score: 8, nextStep: "draft_bug", relatedKnownBug: "BUG-12" }] },
    { ...base, run: 2, analyses: [{ testId: "ui:8", score: 9, nextStep: "draft_bug", relatedKnownBug: null }] },
  ]);
  assert.deepEqual(s.perCase.map((c) => c.knownBugLinked), [true, false]);
  assert.deepEqual(s.byCase, [{ caseId: "known", runs: 2, runsAllRight: 1 }]);
});

test("a run with an error or no failures is never right", () => {
  const s = score([
    { caseId: "x", run: 1, expected: "flaky_test", predictions: [], error: "no test failed" },
    { caseId: "x", run: 2, expected: "flaky_test", predictions: [] },
  ]);
  assert.deepEqual(s.byCase, [{ caseId: "x", runs: 2, runsAllRight: 0 }]);
});
