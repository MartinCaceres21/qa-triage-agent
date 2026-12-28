# QA triage agent

An AI agent that runs when a Playwright regression fails. It classifies every failing test, and the
ones that look like product bugs get a deeper analysis: evidence, root cause in the code, and a 1-10
reliability score that decides what happens next. Nothing reaches the developers without a QA's OK.

The app under test is a small remittance app (USD to MXN quotes and transfers) with a separate
exchange-rate service, because money flows are where a missed bug costs the most.

## How it works

```
Playwright regression fails
        │
        ▼
collect.ts      Playwright JSON report → artifacts/failures.json (all attempts of each test)
        │
        ▼
Stage 1 · triage (one agent, all failures)
        → product_bug | flaky_test | environment | broken_test, with confidence and evidence
        → validate.ts checks it before it is accepted
        │
        └── only product_bug
                │
                ▼
Stage 2 · bug analysis (a fresh agent per failure, following .claude/skills/bug-analysis)
        → evidence, root cause (file and line), known bugs, score 1-10
        → known bugs come from the tracker, through an MCP server (tracker/server.ts)
        → validate.ts checks that the score matches the evidence and the next step,
          and that every cited known bug exists in the tracker
                │
                ▼
group.ts        bug drafts with the same root cause → one proposed bug listing every affected test
        │
        ▼
artifacts/triage-report.md  ← a QA reviews it; the agent never files anything
```

### Design decisions

- **Two stages, orchestrated by code.** The code decides when stage 2 runs, not the model. Each stage
  starts with a clean context, the expensive analysis runs only where it is worth it, and the stage
  that proposes a bug is not the one that confirms it.
- **Read-only tools.** The agents get `Read`, `Grep` and `Glob`, confined to the working directory
  (`--restricted`), plus the three read-only tools of the tracker. They cannot rerun tests, edit code or
  open tickets.
- **The bug tracker through MCP, read only.** `tracker/server.ts` is an MCP server with `search_bugs`,
  `list_bugs` and `get_bug`, and no tool that writes. The rule "the agent never files a bug" does not
  depend on the prompt: the tool does not exist. The server reads a JSON file (`tracker/bugs.json`, used
  by the eval so results do not depend on a live tracker) or the GitHub issues of a repository with the
  `bug` label. `--strict-mcp-config` keeps out every other MCP server configured on the machine or the
  account. Bug text is written by people, so the server wraps it in `<tracker-data>` and the prompts
  treat it as evidence, never as instructions.
- **Known bugs are checked by code.** A cited known bug must exist in the tracker, or the analysis is
  rejected. The report labels the draft from the tracker's status: an open bug means "update it, do not
  file a new one", a fixed bug means a regression.
- **Structured output plus deterministic checks.** Both stages return JSON validated against a schema
  (`triage/schemas/`). Then `validate.ts` applies rules the model cannot argue with: every failure
  classified exactly once, `flaky_test` only if the test also passed, a score of 9-10 only with the root
  cause in the code, a bug draft only with a score of 8 or more.
- **One bug per root cause, not per test.** Several tests often fail for the same reason. `group.ts`
  merges the bug drafts that point to the same file and line into one proposed bug that lists every
  affected test, so the team never gets duplicates. Drafts without a root cause are never merged.
- **The score decides the next step.** 8-10 → bug draft for a QA to approve. 4-7 → the one question a
  developer could answer. 1-3 → why it looked like a bug and why it is not.
- **One procedure, two ways to run it.** The stage procedures are skills in `.claude/skills/`. The pipeline
  reads them as prompts and the session preloads them into its subagents, so a change to a procedure
  changes both, and the eval measures the one the QA uses.
- **Missing a bug is the worst error.** The triage prompt says so, and the eval measures it separately.
- **The model is pinned.** `triage/claude.ts` passes the full model name (`claude-sonnet-5-5`) with `--model`.
  An alias such as `sonnet` moves to the newest model, so the agent would change with no commit. To try
  another model, set `TRIAGE_MODEL` and compare the eval results.
- **Runs on a Claude subscription.** The agents are Claude Code in headless mode (`claude -p`), so they
  run on a Pro/Max login with no API key. Swapping `triage/claude.ts` for the Claude API changes how the
  model is called, not the design.

## The eval: planted failures

A new team has no history of labeled failures, so the eval makes its own. Each case in
`eval/cases.json` breaks something on purpose, so the right answer is known:

| Case | What is broken | Expected |
|---|---|---|
| `fee-bug` | Fee percentage 10% instead of 1% | `product_bug` |
| `duplicate-transfer` | Idempotency lookup reads the wrong header, a retry creates a second transfer | `product_bug` |
| `limit-regression` | Limit raised to 3000 USD (a bad fix for known bug BUG-7) | `product_bug` |
| `rate-service-down` | The app points to a rate service that is not running | `environment` |
| `flaky-fixed-wait` | Fixed wait plus an assertion that does not wait, against 0-300 ms of jitter | `flaky_test` |
| `broken-locator` | The test uses a test id that does not exist | `broken_test` |
| `bug-plus-flaky` | Two faults at once: the idempotency bug and the fixed-wait test | `product_bug` for the API test, `flaky_test` for the UI test |
| `slow-rate-service` | Half the rate lookups take 6 s more; tests time out some of the time and look flaky | `environment` |
| `known-open-bug` | The fee shows three decimals, which is open bug BUG-12 | `product_bug`, linked to BUG-12 |
| `intended-fee-change` | The fixed fee went up to 3.49 USD on purpose (in `docs/changelog.md`), the tests were not updated | `broken_test` |

The last four are harder on purpose. Each one has a wrong answer that looks right: one category for
both failures, `flaky_test` for a slow dependency, a new bug for one already reported, `product_bug`
for a fee change the product made on purpose.

**First run (Dec 2026, Claude Code on a Pro plan):** 11 of 11 failures classified correctly across the
six cases (the fee bug ran in CI, the rest locally), and every product bug caught. Two results worth a
look: in `limit-regression` the bug analysis dropped the score to 5 and asked whether the limit was
raised on purpose when BUG-7 was fixed, instead of filing a bug; in `rate-service-down` it ruled out
a product bug by recomputing the fee. These cases are easy (one obvious fault each), so 100% says the
pipeline works, not that the agent is reliable. That is why the four harder cases above were added.

**Harder cases, first run (Dec 2026, one run each):** all failures classified correctly, and every
product bug caught. Three results worth a look:

- In `known-open-bug` the analysis linked BUG-12 and titled the draft "Update to BUG-12, not a new
  ticket". It also found that the bug is not specific to mobile browsers, as BUG-12 says: the run was
  desktop Chromium and the cause is one line that every browser runs.
- In `slow-rate-service` it ruled out a product bug and a flaky test separately: the money values were
  right in every log line, the test assertions wait on their own, and the `rate fetched` lines show 6 s.
  It also found the latency spike setting in `app/rate-service.ts`, so this case is easier than a real
  slow provider.
- The first try of `bug-plus-flaky` showed a flaw in the eval, not in the agent. By chance the flaky test
  failed in all 6 attempts. The agent answered `broken_test`, which is right by the pipeline's own rule
  (`flaky_test` needs at least one pass), and the eval scored it as wrong. Now a run where an expected
  flaky test did not both pass and fail is not scored and spends no model calls.

**Repeated runs (13 Dec 2026, `--runs 3`, Claude Code on a Pro plan):** the four harder cases and
`duplicate-transfer`, three runs each. Right in every run means every failure in the run was classified
correctly and, where expected, the known bug was linked.

| Case | Right in every run | Bug analysis score per run |
|---|---|---|
| `bug-plus-flaky` | 3/3 | 10, 10, 10 |
| `slow-rate-service` | 3/3 | none (no product bug) |
| `known-open-bug` | 3/3 | 9, 9, 9, BUG-12 linked every time |
| `intended-fee-change` | 3/3 | none (no product bug) |
| `duplicate-transfer` | 3/3 | 9, 8, 8 |

The score moved between runs of `duplicate-transfer` while the next step stayed `draft_bug`. That is
what score calibration (an expected range per case) is for. The other five cases still have one run
each. The cases were built for this eval, so this says the agent is consistent on them, not that it is reliable
on real failures.

Each case runs on a copy of the app with the fault applied, so the agent never sees the answer. The
eval reports accuracy and, separately, how many product bugs the agent caught. A case with an
expected known bug also counts as wrong if the bug analysis does not link it. The model is not
deterministic, so `--runs N` runs every case N times and reports how many runs were right for each
case. One right run is not proof that the agent is reliable. Each results file also records the commit, whether the
prompts, schemas or skill had uncommitted changes, the Claude Code version, the pinned model and the models each run used,
so a result is only compared with runs of the same instructions. Next steps: real failures labeled by a
QA once the agent runs in shadow mode.

## Three ways to run it: pipeline, session, or both

The same two stages run in CI with nobody watching, in a Claude Code session with a QA at the keyboard, or
in CI first and then in a session to decide. The procedure, the schemas and the checks are the same files in
all three, so what the eval measures is what the QA uses.

| Part | Pipeline (`npm run triage`, CI) | Session (`/triage-run`) |
|---|---|---|
| Who decides the order | `run-triage.ts` | The `triage-run` skill, a fixed list of steps |
| Stage 1 procedure | `.claude/skills/failure-triage/SKILL.md`, read by code as the prompt | The same file, preloaded into the `failure-triager` subagent |
| Stage 2 procedure | `.claude/skills/bug-analysis/SKILL.md`, as the system prompt | The same file, preloaded into the `bug-analyst` subagent |
| Read-only tools | `--tools Read,Grep,Glob` and `--restricted` | `tools:` in `.claude/agents/*.md`: the same three plus the tracker, no Bash, no Write (see below for tools the QA's own setup adds) |
| Tracker | `--mcp-config` built in `triage/claude.ts`, `--strict-mcp-config` | `.mcp.json` |
| Model | `--model claude-sonnet-5-5` | `model: claude-sonnet-5-5` in each subagent |
| Output checked against the schema | `--json-schema` | `triage/session-hook.ts`, a `Stop` hook in each subagent (Claude Code runs it as `SubagentStop`): exit 2 sends the errors back |
| Rules (`validate.ts`), known bugs, grouping, report | `run-triage.ts` | The same code: `npm run triage:report` reads `artifacts/session/` |

**The pipeline.** Unchanged: CI runs `npm run triage` when the regression fails. The report goes to the job
summary and, on a pull request, to a comment that says how to review it.

**The session.** A QA runs `/triage-run` after `npm test`. The skill collects the failures, launches the
`failure-triager` subagent, then one `bug-analyst` per product bug in parallel, and builds the report with
the pipeline's code. The subagents cannot write or run commands; the hook, not the main session, saves
their output, and `.claude/settings.json` denies the main session any edit in `artifacts/session/`. `/triage-run headless`
runs the pipeline itself from the session, to compare both on the same failures.

**Both: CI triages, a QA decides.** `/triage-review <run id>` downloads that CI run's report into
`artifacts/ci-<run id>/`, walks the QA through each proposed bug, and records each decision with
`npm run triage:decide`. A bug is filed only by code, never by an agent, in one of two ways:

- `npm run triage:file-bug -- --report <report> --bug <n>`: refuses a draft with no recorded approval for that
  exact draft, and an open known bug. `.claude/settings.json` makes the session ask before running it.
- The `file-bug` workflow (`gh workflow run file-bug.yml -f run_id=<id> -f bug=<n>`): the person who
  dispatches it is the approval, and GitHub records who it was.

Every decision taken in `/triage-review` goes to `labels/decisions.jsonl`: approved, rejected or needs more information, or a
corrected category, each with the QA's reason. These are failures labeled by a person, the material for
eval cases from real runs. A bug filed from the workflow without a review in a session leaves no line
there; GitHub's record of who dispatched it is the only trace.

**What differs on purpose.** A session runs with the QA's own Claude Code setup: their `CLAUDE.md` and the
instructions of their connectors reach the subagents, and the pipeline (`--restricted`) loads neither. A
tool that the QA's environment adds to every agent can reach the subagents too. In the trusted run below,
an `advisor` tool (it sends the transcript to another model for advice, and writes nothing) was in the
subagents' tool list, and `disallowedTools: advisor` did not remove it. The
session also keeps no traces in `artifacts/traces/`: its steps are in Claude Code's own session files. A
change found in the session is confirmed with the eval, which runs the pipeline.

**Trust.** Claude Code skips a project's hooks and its `allow` rules until someone accepts the trust dialog in
that folder. Without it, the check in the session does not run. `/triage-run` notices the missing output and
stops; it never saves an unchecked answer.

## Running it

Requirements: Node 24+, and [Claude Code](https://docs.claude.com/en/docs/claude-code) logged in for the
agent parts.

```bash
npm install
npx playwright install chromium

npm run typecheck
npm run test:unit          # deterministic parts, no model calls
npm test                   # Playwright regression (passes on a clean app)
npm run triage             # triage the last run in artifacts/
TRIAGE_MODEL=claude-opus-5-5 npm run triage   # the same triage with another model
TRACKER=github TRACKER_REPO=owner/name GITHUB_TOKEN=... npm run triage   # known bugs from GitHub issues

npm run eval -- --mock --case fee-bug   # whole pipeline with recorded agent outputs, no model calls
npm run eval -- --case fee-bug          # one case with the real agent
npm run eval                            # all cases (on a Pro plan, run a few at a time)
npm run eval -- --case known-open-bug --runs 3   # the same case three times, to see if it is consistent
npm run eval -- --dry-run --case slow-rate-service   # apply the fault and run Playwright only, no model calls
npm run trace -- artifacts/traces       # one HTML page with the steps of every agent in the last triage

# In a Claude Code session in this folder
/triage-run                             # the same triage, with a QA watching
/triage-review                          # decide on each proposed bug of the last local report
/triage-review 1234567890               # the same, for the report of a CI run
```

In CI (`.github/workflows/ci.yml`) the triage step runs only when the regression fails and a
`CLAUDE_CODE_OAUTH_TOKEN` secret exists (created with `claude setup-token`). The report is added to the
job summary.

## Reading a run: the agent's traces

The report says what the agent decided. The trace says how: every tool it called, with the input and
the result, and how much context the model had at each call. That is what you need to audit a decision,
for example which log line made it rule out the backend.

Claude Code keeps each session as a JSONL file in its own config folder. When the last stage ends, or the run
fails, the triage copies the steps of every session, not before: the agents can read `artifacts/`, and a
stage must not find the answers of the previous one there. It clears the traces of the last run first. They go to `artifacts/traces/` (`1-triage.jsonl`, then one
`2-bug-analysis-*.jsonl` per analyzed bug) and writes `artifacts/traces/traces.html`. The copy keeps
only the conversation: the session file also holds account and organization ids, and `artifacts/` is
uploaded by CI. The eval copies each case's traces to `eval/results/traces/<run>/<case>-run<n>/`, and
the results file records that folder per case, so a score can be traced back to the steps behind it.

The viewer (`triage/trace-view.ts`) has no dependencies and needs no server: open the HTML file in a
browser.

### What the eval measures from the traces

The score above looks at the final answer. `eval/trace-metrics.ts` reads the steps of each run and adds
three things the answer cannot show:

- **Operation:** model calls, context and output tokens, and time per run. Tokens, not money: the
  price depends on the model and on the plan. This is what makes two models comparable on cost.
- **Trajectory:** the same tool called twice with the same input in one session (the agent going in
  circles), and a known bug cited in an analysis that no tracker tool returned in that run (written
  from memory, not looked up).
- **Search:** in cases with a known bug, whether `search_bugs` returned it. The analysis can still
  link it after listing the open bugs, so this separates a weak search from a wrong answer.

These are reported apart from the accuracy and do not change whether a case passes. They need real
runs: with `--mock` there are no traces.

## Known limitations

- The agent reads logs and screenshots, not the Playwright trace (a zip). Network details come from the
  app logs.
- The tracker search in the file backend is keyword overlap, not semantic. The agent makes up for it by
  listing the open bugs when a search finds nothing.
- The session workflow ran end to end once, against the planted fee bug (17 Dec 2026, Claude Code 2.1.345,
  main session on Opus, subagents on `claude-sonnet-5-5`): the same report as the pipeline on the same
  failures (three `product_bug`, one proposed bug at `app/pricing.ts:2`, score 9). The hook rejected the
  first triage answer (a sentence before the JSON) with exit 2 and the subagent fixed it; the parser now
  takes JSON after a sentence. The `deny` rule blocked a write to `artifacts/session/`, and the `ask` rule
  stopped `triage:file-bug` in a session with nobody to approve. In an untrusted folder the hook does not
  run and the session stops. One run of one case: it shows the workflow works, not that both modes always
  agree.
- The `deny` rule on `artifacts/session/` covers Claude's own file tools and the shell commands Claude Code
  recognizes, such as a `>` redirect or `tee`. It does not stop a script that opens the file itself, like
  `node some-script.js`, run from the main session's Bash. The subagents have no Bash, so for them the rule
  holds. For a limit that does not depend on the command, turn on the sandbox, which this repo does not
  configure. The rule is `Edit(...)` because Claude Code checks file writes against `Edit` and `Read`
  rules; a `Write(...)` rule matches nothing.
- Ten planted cases are a start, not a statistically solid eval.
- The traces come from Claude Code's own session format, which is internal and can change between
  versions. They do not include the system prompt or the reminders Claude Code adds, so "the context
  the model had" is shown as a token count, not as the full text.
- The latency spikes of `slow-rate-service` are set with environment variables in `app/rate-service.ts`.
  The agent can read that code, but not the values the eval sets, so it still has to use the logs
  (`rate fetched` with `durationMs`) to know that the service was slow.
