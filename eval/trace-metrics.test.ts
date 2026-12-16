import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSession } from "../triage/trace.ts";
import { traceMetrics } from "./trace-metrics.ts";
import { score } from "./score.ts";

const tracker = (ids: string[]) => `<tracker-data>\n${JSON.stringify(ids.map((id) => ({ id, title: "t" })), null, 2)}\n</tracker-data>`;

// A made-up bug analysis: it lists the bugs, runs the same search twice, then answers.
const analysis = cleanSession([
  { type: "user", timestamp: "2026-12-09T10:00:00.000Z", message: { content: "Analyze ui:8." } },
  { type: "assistant", timestamp: "2026-12-09T10:00:01.000Z", message: { id: "m1", usage: { input_tokens: 10, cache_read_input_tokens: 990, output_tokens: 20 }, content: [
    { type: "tool_use", id: "t1", name: "mcp__tracker__list_bugs", input: { status: "open" } },
    { type: "tool_use", id: "t2", name: "mcp__tracker__search_bugs", input: { query: "fee" } },
  ] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: tracker(["BUG-3", "BUG-12"]) }] }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: tracker(["BUG-3"]) }] }] } },
  { type: "assistant", timestamp: "2026-12-09T10:00:03.000Z", message: { id: "m2", usage: { input_tokens: 5, cache_read_input_tokens: 1995, output_tokens: 30 }, content: [
    { type: "tool_use", id: "t3", name: "mcp__tracker__search_bugs", input: { query: "fee" } },
  ] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t3", content: "Error: timeout", is_error: true }] } },
  { type: "assistant", timestamp: "2026-12-09T10:00:05.000Z", message: { id: "m3", usage: { input_tokens: 5, cache_read_input_tokens: 2995, output_tokens: 40 }, content: [
    { type: "tool_use", id: "t4", name: "StructuredOutput", input: {} },
  ] } },
].map((e) => JSON.stringify(e)).join("\n"));

const metrics = traceMetrics([{ name: "2-bug-analysis-ui-8", entries: analysis }]);

test("operation: model calls, tokens and time of the run", () => {
  assert.equal(metrics.modelCalls, 3);
  assert.equal(metrics.contextTokens, 1000 + 2000 + 3000);
  assert.equal(metrics.outputTokens, 90);
  assert.equal(metrics.durationMs, 5000);
});

test("trajectory: the final answer is not a tool call, a repeated call is flagged", () => {
  assert.equal(metrics.toolCalls, 3);
  assert.equal(metrics.toolErrors, 1);
  assert.deepEqual(metrics.repeatedToolCalls, [{ trace: "2-bug-analysis-ui-8", name: "mcp__tracker__search_bugs", input: '{"query":"fee"}' }]);
});

test("search: bugs seen from any tracker tool, and from search_bugs alone", () => {
  assert.deepEqual(metrics.bugsSeen, ["BUG-12", "BUG-3"]);
  assert.deepEqual(metrics.bugsFoundBySearch, ["BUG-3"]);
});

test("score separates a linked known bug from one the search found, and flags a bug cited without lookup", () => {
  const base = { caseId: "known", expected: "product_bug" as const, expectedKnownBug: "BUG-12", predictions: [{ testId: "ui:8", category: "product_bug" as const }], metrics };
  const s = score([
    { ...base, run: 1, analyses: [{ testId: "ui:8", score: 8, nextStep: "draft_bug", relatedKnownBug: "BUG-12" }] },
    { ...base, run: 2, analyses: [{ testId: "ui:8", score: 8, nextStep: "draft_bug", relatedKnownBug: "BUG-7" }] },
  ]);
  assert.deepEqual(s.perCase.map((c) => c.knownBugLinked), [true, false]);
  assert.deepEqual(s.knownBugSearch, { found: 0, runs: 2 });
  assert.deepEqual(s.trajectory.citedWithoutLookup, [{ caseId: "known", run: 2, testId: "ui:8", bug: "BUG-7" }]);
  assert.equal(s.operation.runs, 2);
  assert.equal(s.operation.contextTokens, 6000);
});

test("without traces the operation numbers are empty, not zero", () => {
  const s = score([{ caseId: "x", run: 1, expected: "environment", predictions: [{ testId: "ui:8", category: "environment" }] }]);
  assert.equal(s.operation.runs, 0);
  assert.equal(s.operation.modelCalls, null);
  assert.equal(s.knownBugSearch, null);
});
