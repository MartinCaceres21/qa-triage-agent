// Runs Claude Code headless (claude -p). It uses the Claude Code login, so it runs on a Pro/Max
// subscription with no API key. Read-only tools: the agent can look, not change anything.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type ClaudeRun = { data: unknown; turns?: number; durationMs?: number; models: string[]; sessionId?: string };

const ROOT = resolve(import.meta.dirname, "..");
const FILE_TOOLS = ["Read", "Grep", "Glob"];
// The full model name, not an alias such as "sonnet": an alias moves to the newest model, and the agent
// would change without a commit. TRIAGE_MODEL tries another model without editing code.
export const MODEL = process.env.TRIAGE_MODEL ?? "claude-sonnet-5-5";
// The bug tracker, through our own MCP server (tracker/server.ts). It has no tool that writes.
export const TRACKER_TOOLS = ["list_bugs", "search_bugs", "get_bug"].map((t) => `mcp__tracker__${t}`);

function trackerMcpConfig(): string {
  const env = Object.fromEntries(
    ["TRACKER", "TRACKER_FILE", "TRACKER_REPO", "GITHUB_REPOSITORY", "GITHUB_TOKEN"].flatMap((k) => (process.env[k] ? [[k, process.env[k] as string]] : [])),
  );
  return JSON.stringify({ mcpServers: { tracker: { command: process.execPath, args: [join(ROOT, "tracker", "server.ts")], env } } });
}

export function runClaude(opts: { prompt: string; schemaFile: string; cwd: string; appendSystemPromptFile?: string; mockFile?: string }): ClaudeRun {
  if (opts.mockFile) return { data: JSON.parse(readFileSync(opts.mockFile, "utf8")), models: [] };

  const args = [
    "-p", opts.prompt,
    "--model", MODEL,
    "--output-format", "json",
    "--json-schema", readFileSync(opts.schemaFile, "utf8"),
    // Restricted mode keeps the file tools inside cwd and ignores the user's own settings.
    "--restricted",
    "--tools", FILE_TOOLS.join(","),
    // Only the tracker: not the MCP servers configured on this machine or account.
    "--strict-mcp-config",
    "--mcp-config", trackerMcpConfig(),
    "--allowedTools", [...FILE_TOOLS, ...TRACKER_TOOLS].join(","),
  ];
  if (opts.appendSystemPromptFile) args.push("--append-system-prompt-file", opts.appendSystemPromptFile);

  const res = spawnSync("claude", args, { cwd: opts.cwd, encoding: "utf8", maxBuffer: 50 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`claude exited with ${res.status}: ${res.stderr || res.stdout}`);

  const out = JSON.parse(res.stdout) as { is_error?: boolean; result?: string; structured_output?: unknown; num_turns?: number; duration_ms?: number; modelUsage?: Record<string, unknown>; session_id?: string };
  if (out.is_error) throw new Error(`claude reported an error: ${out.result}`);

  // With --json-schema the validated object comes in structured_output; fall back to parsing the text.
  const data = out.structured_output ?? parseJsonFromText(out.result ?? "");
  // Claude Code also calls a small model for its own housekeeping, so this can list more than one.
  return { data, turns: out.num_turns, durationMs: out.duration_ms, models: Object.keys(out.modelUsage ?? {}), sessionId: out.session_id };
}

function parseJsonFromText(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  return JSON.parse(fenced ? fenced[1] : text);
}
