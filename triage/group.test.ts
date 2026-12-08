import { test } from "node:test";
import assert from "node:assert/strict";
import { groupByRootCause } from "./group.ts";
import type { BugAnalysis } from "./validate.ts";

const draft = (title: string) => ({ title, steps: ["1"], expected: "e", actual: "a", severity: "critical" });
const analysis = (testId: string, score: number, rootCause: BugAnalysis["rootCause"], overrides: Partial<BugAnalysis> = {}): BugAnalysis => ({
  testId, score, nextStep: "draft_bug", summary: "s", evidence: ["e"], rootCause, relatedKnownBug: null, bugDraft: draft(`bug from ${testId}`), ...overrides,
});
const fee = { file: "app/pricing.ts", line: 2, explanation: "10% instead of 1%" };

test("failures with the same root cause become one proposed bug that lists every test", () => {
  const bugs = groupByRootCause([analysis("ui:8", 9, fee), analysis("api:5", 9, fee), analysis("ui:16", 8, fee)]);
  assert.equal(bugs.length, 1);
  assert.deepEqual(bugs[0].tests, ["ui:8", "api:5", "ui:16"]);
});

test("the draft comes from the analysis with the highest score", () => {
  const [bug] = groupByRootCause([analysis("ui:16", 8, fee), analysis("api:5", 10, fee)]);
  assert.equal(bug.draft.title, "bug from api:5");
  assert.equal(bug.score, 10);
});

test("different root causes stay separate", () => {
  const limit = { file: "app/pricing.ts", line: 4, explanation: "limit 3000" };
  assert.equal(groupByRootCause([analysis("a", 9, fee), analysis("b", 9, limit)]).length, 2);
});

test("drafts without a root cause are never merged", () => {
  assert.equal(groupByRootCause([analysis("a", 8, null), analysis("b", 8, null)]).length, 2);
});

test("only draft_bug analyses become proposed bugs", () => {
  const question = analysis("c", 5, null, { nextStep: "ask_question", bugDraft: undefined, question: "q" });
  assert.equal(groupByRootCause([question]).length, 0);
});

test("keeps a related known bug if any analysis in the group found one", () => {
  const [bug] = groupByRootCause([analysis("a", 9, fee), analysis("b", 9, fee, { relatedKnownBug: "BUG-7" })]);
  assert.equal(bug.relatedKnownBug, "BUG-7");
});
