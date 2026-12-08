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
        → validate.ts checks that the score matches the evidence and the next step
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
- **Read-only tools.** The agents get `Read`, `Grep` and `Glob` only. They cannot rerun tests, edit
  code or open tickets.
- **Structured output plus deterministic checks.** Both stages return JSON validated against a schema
  (`triage/schemas/`). Then `validate.ts` applies rules the model cannot argue with: every failure
  classified exactly once, `flaky_test` only if the test also passed, a score of 9-10 only with the root
  cause in the code, a bug draft only with a score of 8 or more.
- **One bug per root cause, not per test.** Several tests often fail for the same reason. `group.ts`
  merges the bug drafts that point to the same file and line into one proposed bug that lists every
  affected test, so the team never gets duplicates. Drafts without a root cause are never merged.
- **The score decides the next step.** 8-10 → bug draft for a QA to approve. 4-7 → the one question a
  developer could answer. 1-3 → why it looked like a bug and why it is not.
- **Missing a bug is the worst error.** The triage prompt says so, and the eval measures it separately.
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

**First run (Dec 2026, Claude Code on a Pro plan):** 11 of 11 failures classified correctly across the
six cases (the fee bug ran in CI, the rest locally), and every product bug caught. Two results worth a
look: in `limit-regression` the bug analysis dropped the score to 5 and asked whether the limit was
raised on purpose when BUG-7 was fixed, instead of filing a bug; in `rate-service-down` it ruled out
a product bug by recomputing the fee. These cases are easy (one obvious fault each), so 100% says the
pipeline works, not that the agent is reliable. Harder cases come next: two faults at once, a flaky
test that is really a slow dependency, and failures whose intent is ambiguous.

Each case runs on a copy of the app with the fault applied, so the agent never sees the answer. The
eval reports accuracy and, separately, how many product bugs the agent caught. Next steps: more cases
per category, and real failures labeled by a QA once the agent runs in shadow mode.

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

npm run eval -- --mock --case fee-bug   # whole pipeline with recorded agent outputs, no model calls
npm run eval -- --case fee-bug          # one case with the real agent
npm run eval                            # all cases (on a Pro plan, run a few at a time)
```

In CI (`.github/workflows/ci.yml`) the triage step runs only when the regression fails and a
`CLAUDE_CODE_OAUTH_TOKEN` secret exists (created with `claude setup-token`). The report is added to the
job summary.

## Known limitations

- The agent reads logs and screenshots, not the Playwright trace (a zip). Network details come from the
  app logs.
- `Read` is allowed without a path restriction; in the eval the agent works on a temporary copy that
  does not include `eval/`.
- Six planted cases are a start, not a statistically solid eval.
