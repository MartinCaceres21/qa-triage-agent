import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSession, toSteps } from "./trace.ts";
import { renderTrace } from "./trace-view.ts";

// A made-up session in Claude Code's format: private metadata, a prompt, one call with two parallel
// tool calls, then text and the final answer in a second call.
const session = [
  { type: "session-owner", accountUuid: "acc-1", organizationUuid: "org-1", sessionId: "s1" },
  { type: "user", timestamp: "2026-12-09T10:00:00.000Z", message: { role: "user", content: "Classify the failures." } },
  { type: "assistant", timestamp: "2026-12-09T10:00:01.000Z", message: { id: "m1", model: "claude-test", usage: { input_tokens: 2, cache_read_input_tokens: 1000, output_tokens: 50 }, content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/tmp/triage-eval-x/app/pricing.ts" } }] } },
  { type: "assistant", timestamp: "2026-12-09T10:00:01.100Z", message: { id: "m1", model: "claude-test", usage: { input_tokens: 2, cache_read_input_tokens: 1000, output_tokens: 50 }, content: [{ type: "tool_use", id: "t2", name: "Grep", input: { pattern: "fee" } }] } },
  { type: "user", timestamp: "2026-12-09T10:00:02.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "export const FEE = 2.99;" }] } },
  { type: "user", timestamp: "2026-12-09T10:00:02.100Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "app/pricing.ts:1" }], is_error: true }] } },
  { type: "file-history-snapshot", snapshot: {} },
  { type: "assistant", timestamp: "2026-12-09T10:00:04.000Z", message: { id: "m2", model: "claude-test", usage: { input_tokens: 3, cache_read_input_tokens: 1500, output_tokens: 80 }, content: [{ type: "text", text: "The fee <b>is</b> right." }, { type: "tool_use", id: "t3", name: "StructuredOutput", input: { items: [] } }] } },
].map((e) => JSON.stringify(e)).join("\n");

test("cleanSession keeps only the conversation, without account ids", () => {
  const entries = cleanSession(session);
  assert.equal(entries.length, 6);
  const text = JSON.stringify(entries);
  assert.ok(!text.includes("acc-1") && !text.includes("org-1"));
});

test("toSteps groups parallel tool calls in one model call and pairs each with its result", () => {
  const { steps, calls } = toSteps(cleanSession(session));
  assert.deepEqual(calls.map((c) => [c.n, c.contextTokens, c.outputTokens]), [[1, 1002, 50], [2, 1503, 80]]);
  const tools = steps.filter((s) => s.kind === "tool");
  assert.deepEqual(tools.map((t) => [t.call, t.name, t.result, t.isError]), [
    [1, "Read", "export const FEE = 2.99;", false],
    [1, "Grep", "app/pricing.ts:1", true],
    [2, "StructuredOutput", "", false],
  ]);
  assert.equal(steps[0].kind, "prompt");
});

test("renderTrace escapes the model's text and shows the workdir-relative path", () => {
  const html = renderTrace("1-triage", cleanSession(session));
  assert.ok(html.includes("The fee &lt;b&gt;is&lt;/b&gt; right."));
  assert.ok(!html.includes("<b>is</b>"));
  assert.ok(html.includes("<td>app/pricing.ts</td>"));
  assert.ok(html.includes("2 model calls"));
});
