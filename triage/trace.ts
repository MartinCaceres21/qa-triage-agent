// Keeps the steps of each agent run. Claude Code writes every session as a JSONL file under its own
// config folder; the run only reports the final answer. This copies the steps next to the report, so a
// result can be traced back to what the model saw and did.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Block = { type: string; [key: string]: unknown };
type Usage = { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number };
export type TraceEntry = {
  type: "user" | "assistant";
  timestamp?: string;
  message: { id?: string; model?: string; content: string | Block[]; usage?: Usage; stop_reason?: string };
};

export type Step =
  | { kind: "prompt"; text: string }
  | { kind: "text"; call: number; text: string; at?: string }
  | { kind: "thinking"; call: number; text: string; at?: string }
  | { kind: "tool"; call: number; name: string; input: unknown; result: string; isError: boolean; at?: string };

export type Call = { n: number; model?: string; contextTokens: number; outputTokens: number; at?: string };

function configDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
}

// The folder name is the session's working directory, encoded by Claude Code. Looking the id up in every
// folder avoids depending on that encoding.
export function findSessionFile(sessionId: string): string | undefined {
  const projects = join(configDir(), "projects");
  if (!existsSync(projects)) return undefined;
  for (const dir of readdirSync(projects)) {
    const file = join(projects, dir, `${sessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return undefined;
}

// Only the conversation. The session file also holds account and organization ids, request metadata and
// file snapshots, which must not end up in artifacts that CI publishes.
export function cleanSession(jsonl: string): TraceEntry[] {
  const entries: TraceEntry[] = [];
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    const raw = JSON.parse(line) as { type?: string; timestamp?: string; message?: Record<string, unknown> };
    if ((raw.type !== "user" && raw.type !== "assistant") || !raw.message) continue;
    const m = raw.message;
    entries.push({
      type: raw.type,
      timestamp: raw.timestamp,
      message: {
        id: m.id as string | undefined,
        model: m.model as string | undefined,
        content: m.content as string | Block[],
        usage: m.usage as Usage | undefined,
        stop_reason: m.stop_reason as string | undefined,
      },
    });
  }
  return entries;
}

export function saveTrace(sessionId: string | undefined, outFile: string): string | undefined {
  if (!sessionId) return undefined;
  const source = findSessionFile(sessionId);
  if (!source) {
    console.warn(`Trace not saved: no session file for ${sessionId}`);
    return undefined;
  }
  const entries = cleanSession(readFileSync(source, "utf8"));
  writeFileSync(outFile, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return outFile;
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c === "object" && "text" in c ? String(c.text) : JSON.stringify(c))).join("\n");
  return content == null ? "" : JSON.stringify(content);
}

// One model call can come as several assistant entries that share a message id (parallel tool calls).
export function toSteps(entries: TraceEntry[]): { steps: Step[]; calls: Call[] } {
  const results = new Map<string, { text: string; isError: boolean }>();
  for (const e of entries) {
    if (e.type !== "user" || typeof e.message.content === "string") continue;
    for (const b of e.message.content) {
      if (b.type === "tool_result") results.set(String(b.tool_use_id), { text: resultText(b.content), isError: b.is_error === true });
    }
  }

  const steps: Step[] = [];
  const calls: Call[] = [];
  const callByMessage = new Map<string, number>();
  for (const e of entries) {
    if (e.type === "user") {
      if (typeof e.message.content === "string") steps.push({ kind: "prompt", text: e.message.content });
      continue;
    }
    const key = e.message.id ?? `entry-${calls.length}`;
    let n = callByMessage.get(key);
    if (n === undefined) {
      n = calls.length + 1;
      callByMessage.set(key, n);
      const u = e.message.usage ?? {};
      calls.push({
        n,
        model: e.message.model,
        contextTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        outputTokens: u.output_tokens ?? 0,
        at: e.timestamp,
      });
    }
    const content = typeof e.message.content === "string" ? [{ type: "text", text: e.message.content }] : e.message.content;
    for (const b of content) {
      if (b.type === "text" && String(b.text).trim()) steps.push({ kind: "text", call: n, text: String(b.text), at: e.timestamp });
      else if (b.type === "thinking" && String(b.thinking ?? "").trim()) steps.push({ kind: "thinking", call: n, text: String(b.thinking), at: e.timestamp });
      else if (b.type === "tool_use") {
        const r = results.get(String(b.id));
        steps.push({ kind: "tool", call: n, name: String(b.name), input: b.input, result: r?.text ?? "", isError: r?.isError ?? false, at: e.timestamp });
      }
    }
  }
  return { steps, calls };
}
