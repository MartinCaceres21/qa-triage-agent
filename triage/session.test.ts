import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkStageOutput, parseJsonFromText } from "./check.ts";
import { draftId, isApproved, type Decision } from "./decisions.ts";
import type { ProposedBug } from "./group.ts";
import type { BugAnalysis } from "./validate.ts";

const HOOK = join(import.meta.dirname, "session-hook.ts");
const failures = [{ testId: "a:1", title: "a", attempts: [], passed: 0, failed: 2 }];
const analysis: BugAnalysis = {
  testId: "a:1", score: 9, nextStep: "draft_bug", summary: "fee is 10%", evidence: ["fee 12.99"],
  rootCause: { file: "app/pricing.ts", line: 3, explanation: "0.1 instead of 0.01" }, relatedKnownBug: null,
  bugDraft: { title: "Fee 10%", steps: ["quote 100 USD"], expected: "3.99", actual: "12.99", severity: "major" },
};

test("checks the schema before the rules", () => {
  assert.deepEqual(checkStageOutput("bug-analysis", analysis, failures), []);
  const errors = checkStageOutput("bug-analysis", { ...analysis, score: 11, extra: true }, failures);
  assert.ok(errors.some((e) => e.startsWith("schema: score")));
  assert.ok(errors.some((e) => e.includes("extra")));
});

test("applies the same rules as the pipeline", () => {
  assert.deepEqual(checkStageOutput("bug-analysis", { ...analysis, rootCause: null }, failures), ["a:1: score 9 requires the root cause in the code"]);
  assert.deepEqual(checkStageOutput("triage", { items: [] }, failures), ["a:1: failing test was not classified"]);
});

test("parses JSON with or without a fenced block", () => {
  assert.deepEqual(parseJsonFromText('Done.\n```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonFromText('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonFromText('All three share one cause.\n\n{"items": [{"a": {"b": 1}}]}'), { items: [{ a: { b: 1 } }] });
  assert.throws(() => parseJsonFromText("All three share one cause."));
});

function runHook(dir: string, stage: string, message: string, agentId = "agent-1") {
  return spawnSync("node", [HOOK, stage], {
    input: JSON.stringify({ agent_id: agentId, last_assistant_message: message }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
    encoding: "utf8",
  });
}

function project() {
  const dir = mkdtempSync(join(tmpdir(), "session-hook-"));
  mkdirSync(join(dir, "artifacts"));
  writeFileSync(join(dir, "artifacts", "failures.json"), JSON.stringify(failures));
  return dir;
}

test("hook: saves a valid output where run-triage --from reads it", () => {
  const dir = project();
  const res = runHook(dir, "bug-analysis", JSON.stringify(analysis));
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "artifacts", "session", "bug-analysis-a-1.json"), "utf8")), analysis);
});

test("hook: exit 2 with the errors when the output breaks a rule", () => {
  const dir = project();
  const res = runHook(dir, "bug-analysis", JSON.stringify({ ...analysis, rootCause: null }));
  assert.equal(res.status, 2);
  assert.match(res.stderr, /score 9 requires the root cause in the code/);
  assert.equal(existsSync(join(dir, "artifacts", "session", "bug-analysis-a-1.json")), false);
});

test("hook: lets the subagent stop after repeated rejections, and keeps the output as invalid", () => {
  const dir = project();
  assert.equal(runHook(dir, "triage", "not json").status, 2);
  assert.equal(runHook(dir, "triage", "not json").status, 2);
  assert.equal(runHook(dir, "triage", "not json").status, 0);
  assert.ok(existsSync(join(dir, "artifacts", "session", "triage.invalid.json")));
  // Another subagent starts with its own count.
  assert.equal(runHook(dir, "triage", "not json", "agent-2").status, 2);
});

const bug: ProposedBug = { rootCause: analysis.rootCause, score: 9, tests: ["a:1"], draft: analysis.bugDraft!, relatedKnownBug: null };
const decision = (d: "approved" | "rejected", id = draftId(bug)): Decision => ({
  kind: "bug", decidedAt: "", report: "r", draftId: id, tests: bug.tests, score: 9, rootCause: bug.rootCause, decision: d, reason: "x",
});

test("approval: only for the exact draft, and the last decision counts", () => {
  assert.equal(isApproved(bug, []), false);
  assert.equal(isApproved(bug, [decision("approved")]), true);
  assert.equal(isApproved(bug, [decision("approved"), decision("rejected")]), false);
  assert.equal(isApproved({ ...bug, score: 8 }, [decision("approved")]), false);
});
