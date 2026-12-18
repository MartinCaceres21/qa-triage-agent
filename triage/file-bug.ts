// Files one proposed bug from a triage report as a GitHub issue. Code files it, never the agent: no agent
// has a tool that writes, and this script refuses a draft without a QA's approval.
// Usage: node triage/file-bug.ts --report <triage-report.json> --bug <n> [--repo owner/name] [--dry-run]
// Approval: a recorded "approved" decision on this exact draft (triage/decide.ts), or, in GitHub Actions,
// a person who dispatched the file-bug workflow by hand.
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { trackerFromEnv } from "../tracker/backend.ts";
import { bugAt, draftId, isApproved, issueFor, readDecisions, readReport } from "./decisions.ts";

const { values } = parseArgs({ options: { report: { type: "string" }, bug: { type: "string" }, repo: { type: "string" }, "dry-run": { type: "boolean" } } });
if (!values.report || !values.bug) {
  console.error("file-bug: --report and --bug are required");
  process.exit(1);
}

const bug = bugAt(readReport(values.report), Number(values.bug));
const dispatchedBy = process.env.GITHUB_EVENT_NAME === "workflow_dispatch" ? process.env.GITHUB_ACTOR : undefined;

if (!dispatchedBy && !isApproved(bug, readDecisions())) {
  console.error(`file-bug: draft ${draftId(bug)} has no approval. Record it first: node triage/decide.ts --report ${values.report} --bug ${values.bug} --decision approved --reason "..."`);
  process.exit(1);
}
// Same rule as the report: an open known bug is updated, not filed again; a fixed one is a regression.
const known = bug.relatedKnownBug ? await trackerFromEnv().get(bug.relatedKnownBug) : null;
if (known?.status === "open") {
  console.error(`file-bug: this draft matches open bug ${known.id}. Update that bug instead of filing a new one.`);
  process.exit(1);
}

const issue = issueFor(bug);
const notes = [
  known ? `_Regression of fixed bug ${known.id}: ${known.title}._` : "",
  dispatchedBy ? `_Filed from the file-bug workflow, dispatched by @${dispatchedBy}._` : "",
].filter(Boolean);
const body = [issue.body, ...notes].join("\n\n");
if (values["dry-run"]) {
  console.log(`# ${issue.title}\n\n${body}`);
  process.exit(0);
}

const args = ["issue", "create", "--title", issue.title, "--body", body, "--label", "bug"];
if (values.repo) args.push("--repo", values.repo);
const res = spawnSync("gh", args, { stdio: "inherit" });
process.exit(res.status ?? 1);
