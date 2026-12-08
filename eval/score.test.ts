import { test } from "node:test";
import assert from "node:assert/strict";
import { score } from "./score.ts";

const summary = score([
  { caseId: "fee-bug", expected: "product_bug", predictions: [
    { testId: "ui:8", category: "product_bug" },
    { testId: "api:5", category: "broken_test" },
  ] },
  { caseId: "rate-down", expected: "environment", predictions: [{ testId: "ui:8", category: "environment" }] },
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
