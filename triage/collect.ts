// Turns the Playwright JSON report into the list of failures the agent reads.
import { readFileSync, writeFileSync } from "node:fs";

type PwAttachment = { name: string; contentType: string; path?: string };
type PwResult = { status: string; duration: number; error?: { message?: string }; errors?: { message?: string }[]; attachments?: PwAttachment[] };
type PwSpec = { title: string; file: string; line: number; tests: { results: PwResult[] }[] };
type PwSuite = { title: string; file?: string; specs?: PwSpec[]; suites?: PwSuite[] };
export type PwReport = { suites: PwSuite[] };

export type Attempt = { status: string; error: string | null; durationMs: number; attachments: { name: string; path: string }[] };
export type Failure = { testId: string; title: string; attempts: Attempt[]; passed: number; failed: number };

const ANSI = /\u001b\[[0-9;]*m/g;
const OK = new Set(["passed", "skipped"]);

function errorOf(r: PwResult): string | null {
  const message = r.error?.message ?? r.errors?.[0]?.message;
  return message ? message.replace(ANSI, "").slice(0, 2000) : null;
}

export function collectFailures(report: PwReport, testDir = "tests"): Failure[] {
  const failures: Failure[] = [];

  const walk = (suite: PwSuite, describes: string[]) => {
    const isFileSuite = suite.file !== undefined && suite.title === suite.file;
    const path = isFileSuite || !suite.title ? describes : [...describes, suite.title];

    for (const spec of suite.specs ?? []) {
      const results = spec.tests.flatMap((t) => t.results);
      const attempts: Attempt[] = results.map((r) => ({
        status: r.status,
        error: errorOf(r),
        durationMs: r.duration,
        attachments: (r.attachments ?? []).filter((a) => a.path).map((a) => ({ name: a.name, path: a.path as string })),
      }));
      const failed = attempts.filter((a) => !OK.has(a.status)).length;
      if (failed === 0) continue;
      failures.push({
        testId: `${testDir}/${spec.file}:${spec.line}`,
        title: [...path, spec.title].join(" › "),
        attempts,
        passed: attempts.length - failed,
        failed,
      });
    }
    for (const child of suite.suites ?? []) walk(child, path);
  };

  for (const suite of report.suites) walk(suite, []);
  return failures;
}

if (import.meta.main) {
  const dir = process.argv[2] ?? "artifacts";
  const report = JSON.parse(readFileSync(`${dir}/results.json`, "utf8")) as PwReport;
  const failures = collectFailures(report);
  writeFileSync(`${dir}/failures.json`, JSON.stringify(failures, null, 2));
  console.log(`${failures.length} failing test(s) written to ${dir}/failures.json`);
}
