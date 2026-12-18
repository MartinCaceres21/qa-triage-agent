---
name: triage-review
description: Review a triage report with a QA, from a local run or from a CI run, and record a decision on each proposed bug and each wrong category. A person runs it with /triage-review, optionally with a GitHub Actions run id.
disable-model-invocation: true
argument-hint: "[ci-run-id]"
---

# Review a triage report

The agent proposes; a QA decides. This skill walks the QA through the report and records each decision in
`labels/decisions.jsonl` with `npm run triage:decide`. A decision does two jobs: a bug is filed only with a
recorded approval, and every decision is a failure labeled by a person, for the eval.

## 1. Get the report

- **No argument:** use `artifacts/triage-report.json` from the last local run (/triage-run or
  `npm run triage`).
- **A CI run id:** download that run's artifacts into their own folder, so they never mix with the local
  ones: `gh run download <run-id> --name artifacts --dir artifacts/ci-<run-id>`. The report is
  `artifacts/ci-<run-id>/triage-report.json`, and the agents' steps are in
  `artifacts/ci-<run-id>/traces/traces.html`.

If there is no report, say so and stop. Call the report's path `<report>` below.

## 2. Go through it with the QA

For each proposed bug, in order, show the title, score, root cause, affected tests, expected and actual.
Answer the QA's questions from the report, the traces, the code and the logs. Reading is fine; do not run
tests or change code to settle a question unless the QA asks.

Then ask for the decision and its reason, and record it:

```
npm run triage:decide -- --report <report> --bug <n> --decision approved|rejected|needs_info --reason "<the QA's reason>"
```

If the QA says a category is wrong (for example a `flaky_test` that is really an `environment` problem),
record that too:

```
npm run triage:decide -- --report <report> --test "<testId>" --category <correct category> --reason "<the QA's reason>"
```

Write the reason in the QA's words. Never record a decision the QA did not give.

## 3. Close

Show the decisions recorded in this review. For each approved bug, give the QA the two ways to file it,
and do not run either one unless the QA asks you to in this conversation:

- From this machine: `npm run triage:file-bug -- --report <report> --bug <n>`. The script checks that
  the approval exists and that the bug is not an open known bug.
- From GitHub, for a CI run: `gh workflow run file-bug.yml -f run_id=<run-id> -f bug=<n>`. The workflow
  records who dispatched it.

Remind the QA to commit `labels/decisions.jsonl`: rejected drafts and corrected categories are the
cases the eval is still missing.
