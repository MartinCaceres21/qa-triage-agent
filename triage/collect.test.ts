import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { collectFailures, type PwReport } from "./collect.ts";

const report = JSON.parse(readFileSync(join(import.meta.dirname, "..", "eval", "fixtures", "results.sample.json"), "utf8")) as PwReport;
const failures = collectFailures(report);

test("keeps only the tests that failed at least once", () => {
  assert.deepEqual(failures.map((f) => f.testId), ["tests/transfer-ui.spec.ts:8", "tests/transfer-api.spec.ts:12"]);
});

test("builds the title from the describe blocks, without the file name", () => {
  assert.equal(failures[0].title, "Transfer UI › quote shows the fee and the amount the recipient gets");
});

test("counts passes and failures across repeated runs of the same test", () => {
  assert.equal(failures[0].passed, 1);
  assert.equal(failures[0].failed, 1);
});

test("strips terminal colors from error messages and reads errors[] when error is missing", () => {
  assert.equal(failures[0].attempts[1].error, 'Expected: "3.99 USD"\nReceived: ""');
  assert.equal(failures[1].attempts[0].error, "Expected: 400\nReceived: 200");
});

test("keeps attachment paths so the agent can look at the screenshot", () => {
  assert.deepEqual(failures[0].attempts[1].attachments, [{ name: "screenshot", path: "artifacts/test-results/quote/test-failed-1.png" }]);
});
