// SubagentStop hook for the triage subagents in an interactive session (.claude/agents/).
// It replaces what --json-schema and validate.ts do in the pipeline: the subagent's last message must be
// the stage output, valid against the same schema and rules. If it is, the hook saves it to
// artifacts/session/, named like the files run-triage.ts --from reads, so the main session never writes
// the output itself. If it is not, exit 2 sends the errors back and the subagent keeps working.
// Usage (from the agent's frontmatter): node triage/session-hook.ts <triage|bug-analysis>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkStageOutput, parseJsonFromText, type Stage } from "./check.ts";
import type { Failure } from "./collect.ts";

// A Stop hook that always exits 2 never lets the agent stop (lesson: agentes-autonomos tema 04, §05).
// After this many rejected answers the subagent may stop; its output is kept as .invalid.json, so the
// report step fails and the person sees why.
const MAX_REJECTIONS = 2;

const stage = process.argv[2] as Stage;
if (stage !== "triage" && stage !== "bug-analysis") {
  console.error(`session-hook: unknown stage "${process.argv[2]}"`);
  process.exit(2);
}

const input = JSON.parse(readFileSync(0, "utf8")) as { agent_id?: string; session_id?: string; last_assistant_message?: string; cwd?: string };
const root = process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd();
const artifacts = join(root, "artifacts");
const outDir = join(artifacts, "session");
mkdirSync(outDir, { recursive: true });

const failuresPath = join(artifacts, "failures.json");
const failures: Failure[] = existsSync(failuresPath) ? JSON.parse(readFileSync(failuresPath, "utf8")) : [];

let data: unknown;
let errors: string[];
try {
  data = parseJsonFromText(input.last_assistant_message ?? "");
  errors = checkStageOutput(stage, data, failures);
} catch (e) {
  errors = [`the last message is not a JSON object: ${(e as Error).message}`];
}

const slug = (testId: string) => testId.replace(/[^a-zA-Z0-9]+/g, "-");
const name = stage === "triage" ? "triage" : `bug-analysis-${slug(String((data as { testId?: unknown })?.testId ?? "unknown"))}`;

if (errors.length === 0) {
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify(data, null, 2));
  process.exit(0);
}

const counterFile = join(outDir, `.rejections-${input.agent_id ?? input.session_id ?? "unknown"}`);
const rejections = (existsSync(counterFile) ? Number(readFileSync(counterFile, "utf8")) : 0) + 1;
writeFileSync(counterFile, String(rejections));

if (rejections > MAX_REJECTIONS) {
  writeFileSync(join(outDir, `${name}.invalid.json`), JSON.stringify({ errors, lastMessage: input.last_assistant_message }, null, 2));
  console.error(`The output was rejected ${rejections} times. Saved as artifacts/session/${name}.invalid.json for the person to review.`);
  process.exit(0);
}

console.error(
  [`Your output did not pass the checks (attempt ${rejections} of ${MAX_REJECTIONS + 1}). Fix it and end with only the corrected JSON object:`, ...errors.map((e) => `- ${e}`)].join("\n"),
);
process.exit(2);
