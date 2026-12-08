import { test } from "node:test";
import assert from "node:assert/strict";
import type { Failure } from "./collect.ts";
import { validateBugAnalysis, validateTriage, type BugAnalysis } from "./validate.ts";

const failure = (testId: string, passed: number, failed: number): Failure => ({ testId, title: testId, attempts: [], passed, failed });
const failures = [failure("a:1", 0, 1), failure("b:2", 2, 2)];

test("accepts a triage that classifies every failure once, with evidence", () => {
  const errors = validateTriage({ items: [
    { testId: "a:1", category: "product_bug", confidence: 9, evidence: "fee 12.99 instead of 3.99" },
    { testId: "b:2", category: "flaky_test", confidence: 8, evidence: "2 passes, 2 failures" },
  ] }, failures);
  assert.deepEqual(errors, []);
});

test("rejects missing, duplicated and unknown tests", () => {
  const errors = validateTriage({ items: [
    { testId: "a:1", category: "product_bug", confidence: 9, evidence: "x" },
    { testId: "a:1", category: "product_bug", confidence: 9, evidence: "x" },
    { testId: "z:9", category: "environment", confidence: 5, evidence: "x" },
  ] }, failures);
  assert.ok(errors.some((e) => e.includes("b:2") && e.includes("not classified")));
  assert.ok(errors.some((e) => e.includes("a:1") && e.includes("2 times")));
  assert.ok(errors.some((e) => e.includes("z:9")));
});

test("rejects flaky_test for a test that never passed", () => {
  const errors = validateTriage({ items: [
    { testId: "a:1", category: "flaky_test", confidence: 6, evidence: "timing" },
    { testId: "b:2", category: "flaky_test", confidence: 8, evidence: "alternates" },
  ] }, failures);
  assert.deepEqual(errors, ["a:1: classified as flaky_test but it never passed in this run"]);
});

const analysis = (overrides: Partial<BugAnalysis>): BugAnalysis => ({
  testId: "a:1", score: 9, nextStep: "draft_bug", summary: "s", evidence: ["log line"],
  rootCause: { file: "app/pricing.ts", line: 2, explanation: "10% instead of 1%" }, relatedKnownBug: null,
  bugDraft: { title: "t", steps: ["1"], expected: "e", actual: "a", severity: "critical" }, ...overrides,
});

test("accepts a consistent bug analysis", () => {
  assert.deepEqual(validateBugAnalysis(analysis({})), []);
});

test("rejects a score that does not match the next step", () => {
  assert.equal(validateBugAnalysis(analysis({ score: 5 })).length, 1);
});

test("rejects a 9 or 10 without the root cause in the code", () => {
  assert.deepEqual(validateBugAnalysis(analysis({ rootCause: null })), ["a:1: score 9 requires the root cause in the code"]);
});

test("requires the question when the next step is to ask", () => {
  const errors = validateBugAnalysis(analysis({ score: 5, nextStep: "ask_question", bugDraft: undefined }));
  assert.deepEqual(errors, ["a:1: ask_question without the question"]);
});
