// What the eval measures from the agent's steps, not from its final answer: what a run costs, and whether
// the agent looked a bug up before citing it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toSteps, type TraceEntry } from "../triage/trace.ts";

export type RunMetrics = {
  modelCalls: number;
  // Every call re-reads its whole context, most of it from cache. The sum is what the run processed.
  contextTokens: number;
  outputTokens: number;
  durationMs: number;
  toolCalls: number;
  toolErrors: number;
  // The same tool with the same input twice in one session: the agent is going in circles.
  repeatedToolCalls: { trace: string; name: string; input: string }[];
  // Bug ids the tracker returned during the run, from any tool, and from search_bugs alone.
  bugsSeen: string[];
  bugsFoundBySearch: string[];
};

// The final answer comes as a tool call. It is not a step of the work.
const ANSWER_TOOL = "StructuredOutput";

function trackerBugIds(result: string): string[] {
  const m = result.match(/<tracker-data>\n([\s\S]*)\n<\/tracker-data>/);
  if (!m) return [];
  try {
    return (JSON.parse(m[1]) as { id?: unknown }[]).map((b) => String(b.id)).filter(Boolean);
  } catch {
    return [];
  }
}

export function traceMetrics(traces: { name: string; entries: TraceEntry[] }[]): RunMetrics {
  const m: RunMetrics = { modelCalls: 0, contextTokens: 0, outputTokens: 0, durationMs: 0, toolCalls: 0, toolErrors: 0, repeatedToolCalls: [], bugsSeen: [], bugsFoundBySearch: [] };
  const seen = new Set<string>();
  const searched = new Set<string>();
  for (const { name, entries } of traces) {
    const { steps, calls } = toSteps(entries);
    m.modelCalls += calls.length;
    for (const c of calls) {
      m.contextTokens += c.contextTokens;
      m.outputTokens += c.outputTokens;
    }
    const times = entries.map((e) => Date.parse(e.timestamp ?? "")).filter((t) => !Number.isNaN(t));
    if (times.length) m.durationMs += Math.max(...times) - Math.min(...times);

    const inputs = new Set<string>();
    for (const s of steps) {
      if (s.kind !== "tool" || s.name === ANSWER_TOOL) continue;
      m.toolCalls++;
      if (s.isError) m.toolErrors++;
      const input = JSON.stringify(s.input);
      const key = `${s.name} ${input}`;
      if (inputs.has(key)) m.repeatedToolCalls.push({ trace: name, name: s.name, input });
      inputs.add(key);
      if (!s.name.startsWith("mcp__tracker__")) continue;
      for (const id of trackerBugIds(s.result)) {
        seen.add(id);
        if (s.name.endsWith("__search_bugs")) searched.add(id);
      }
    }
  }
  m.bugsSeen = [...seen].sort();
  m.bugsFoundBySearch = [...searched].sort();
  return m;
}

export function readTraces(dir: string): { name: string; entries: TraceEntry[] }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().map((f) => ({
    name: f.replace(/\.jsonl$/, ""),
    entries: readFileSync(join(dir, f), "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as TraceEntry),
  }));
}
