// Runs Claude Code headless (claude -p). It uses the Claude Code login, so it runs on a Pro/Max
// subscription with no API key. Read-only tools: the agent can look, not change anything.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export type ClaudeRun = { data: unknown; turns?: number; durationMs?: number };

const READ_ONLY_TOOLS = "Read,Grep,Glob";

export function runClaude(opts: { prompt: string; schemaFile: string; cwd: string; appendSystemPromptFile?: string; mockFile?: string }): ClaudeRun {
  if (opts.mockFile) return { data: JSON.parse(readFileSync(opts.mockFile, "utf8")) };

  const args = [
    "-p", opts.prompt,
    "--output-format", "json",
    "--json-schema", readFileSync(opts.schemaFile, "utf8"),
    "--tools", READ_ONLY_TOOLS,
    "--allowedTools", READ_ONLY_TOOLS,
  ];
  if (opts.appendSystemPromptFile) args.push("--append-system-prompt-file", opts.appendSystemPromptFile);

  const res = spawnSync("claude", args, { cwd: opts.cwd, encoding: "utf8", maxBuffer: 50 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`claude exited with ${res.status}: ${res.stderr || res.stdout}`);

  const out = JSON.parse(res.stdout) as { is_error?: boolean; result?: string; structured_output?: unknown; num_turns?: number; duration_ms?: number };
  if (out.is_error) throw new Error(`claude reported an error: ${out.result}`);

  // With --json-schema the validated object comes in structured_output; fall back to parsing the text.
  const data = out.structured_output ?? parseJsonFromText(out.result ?? "");
  return { data, turns: out.num_turns, durationMs: out.duration_ms };
}

function parseJsonFromText(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return JSON.parse(fenced ? fenced[1] : text);
}
