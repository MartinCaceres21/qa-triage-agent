import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURES = join(ROOT, "eval", "fixtures", "mock", "fee-bug");

// Stands in for the claude command: writes a session file, records which traces it could read when it
// started, and answers with the recorded output of its stage.
const FAKE_CLAUDE = `#!/usr/bin/env node
const { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const prompt = process.argv[process.argv.indexOf("-p") + 1];
const testId = prompt.match(/^Analyze the failing test (\\S+)\\. /)?.[1];
const name = testId ? "bug-analysis-" + testId.replace(/[^a-zA-Z0-9]+/g, "-") : "triage";
const visible = existsSync("artifacts/traces") ? readdirSync("artifacts/traces") : [];
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ name, visible }) + "\\n");
const output = JSON.parse(readFileSync(process.env.FAKE_FIXTURES + "/" + name + ".json", "utf8"));
if (testId && process.env.FAKE_INVALID) output.rootCause = null;
writeFileSync(process.env.CLAUDE_CONFIG_DIR + "/projects/p/" + name + ".jsonl", JSON.stringify({ type: "user", message: { role: "user", content: name } }));
console.log(JSON.stringify({ structured_output: output, session_id: name, modelUsage: { fake: {} } }));
`;

function project() {
  const dir = mkdtempSync(join(tmpdir(), "triage-stages-"));
  for (const d of ["bin", "config/projects/p", "work/artifacts"]) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, "bin", "claude"), FAKE_CLAUDE);
  chmodSync(join(dir, "bin", "claude"), 0o755);
  const { items } = JSON.parse(readFileSync(join(FIXTURES, "triage.json"), "utf8")) as { items: { testId: string }[] };
  const suites = items.map(({ testId }) => {
    const [file, line] = testId.replace(/^tests\//, "").split(":");
    return { title: file, file, specs: [{ title: "t", file, line: Number(line), tests: [{ results: [{ status: "failed", duration: 1, error: { message: "e" } }] }] }] };
  });
  writeFileSync(join(dir, "work", "artifacts", "results.json"), JSON.stringify({ suites }));
  return dir;
}

function runTriage(dir: string, env: Record<string, string> = {}) {
  const log = join(dir, "calls.jsonl");
  const res = spawnSync("node", [join(ROOT, "triage", "run-triage.ts"), "--workdir", join(dir, "work")], {
    encoding: "utf8",
    env: { ...process.env, TRACKER: "", PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(dir, "config"), FAKE_LOG: log, FAKE_FIXTURES: FIXTURES, ...env },
  });
  const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { name: string; visible: string[] });
  return { res, calls, traces: join(dir, "work", "artifacts", "traces") };
}

const STAGE_TRACES = ["1-triage.jsonl", "2-bug-analysis-tests-transfer-api-spec-ts-5.jsonl", "2-bug-analysis-tests-transfer-ui-spec-ts-16.jsonl", "2-bug-analysis-tests-transfer-ui-spec-ts-8.jsonl"];

test("no stage can read the traces of another stage, and all of them are saved at the end", () => {
  const { res, calls, traces } = runTriage(project());
  assert.equal(res.status, 0, res.stderr);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.filter((c) => c.visible.length), []);
  assert.deepEqual(readdirSync(traces).sort(), [...STAGE_TRACES, "traces.html"]);
  const report = JSON.parse(readFileSync(join(traces, "..", "triage-report.json"), "utf8")) as { traces: string[] };
  assert.deepEqual([...report.traces].sort(), STAGE_TRACES.map((t) => `traces/${t}`));
});

test("no stage can read the traces of an earlier run", () => {
  const dir = project();
  const old = join(dir, "work", "artifacts", "traces");
  mkdirSync(old);
  writeFileSync(join(old, "2-bug-analysis-old.jsonl"), "{}\n");
  const { res, calls } = runTriage(dir);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(calls.filter((c) => c.visible.length), []);
  assert.equal(existsSync(join(old, "2-bug-analysis-old.jsonl")), false);
});

test("a run that fails validation still keeps the traces of the stages that ran", () => {
  const { res, calls, traces } = runTriage(project(), { FAKE_INVALID: "1" });
  assert.equal(res.status, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(readdirSync(traces).sort(), ["1-triage.jsonl", "2-bug-analysis-tests-transfer-ui-spec-ts-8.jsonl"]);
});
