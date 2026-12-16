// Renders a saved trace as one HTML page, with no dependencies and no server.
// Usage: node triage/trace-view.ts <trace.jsonl | folder of traces> [--out <file.html>]
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { toSteps, type Call, type Step, type TraceEntry } from "./trace.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The one argument that says what the tool looked at, so the table reads without opening every row.
function target(step: Extract<Step, { kind: "tool" }>): string {
  const input = (step.input ?? {}) as Record<string, unknown>;
  const value = input.file_path ?? input.pattern ?? input.query ?? input.id ?? input.path;
  if (step.name === "StructuredOutput") return "final answer";
  return value === undefined ? "" : String(value).replace(/^\/tmp\/[^/]+\//, "");
}

function seconds(from: string | undefined, at: string | undefined): string {
  if (!from || !at) return "";
  return `+${((Date.parse(at) - Date.parse(from)) / 1000).toFixed(1)} s`;
}

export function renderTrace(name: string, entries: TraceEntry[]): string {
  return page(name, traceSection(name, entries));
}

function traceSection(name: string, entries: TraceEntry[]): string {
  const { steps, calls } = toSteps(entries);
  const start = entries.find((e) => e.timestamp)?.timestamp;
  const callInfo = new Map<number, Call>(calls.map((c) => [c.n, c]));
  const models = [...new Set(calls.map((c) => c.model).filter(Boolean))].join(", ");
  const maxContext = Math.max(0, ...calls.map((c) => c.contextTokens));

  let row = 0;
  let lastCall = 0;
  const rows: string[] = [];
  for (const s of steps) {
    if (s.kind === "prompt") {
      rows.push(`<tr class="prompt"><td></td><td></td><td colspan="3"><details><summary>Prompt</summary><pre>${esc(s.text)}</pre></details></td></tr>`);
      continue;
    }
    // A new model call: what the model had in front, in tokens, before it decided.
    if (s.call !== lastCall) {
      lastCall = s.call;
      const c = callInfo.get(s.call);
      rows.push(`<tr class="call"><td colspan="5">Model call ${s.call} · context ${c?.contextTokens.toLocaleString("en")} tokens · output ${c?.outputTokens.toLocaleString("en")} · ${esc(c?.model ?? "")} ${seconds(start, c?.at)}</td></tr>`);
    }
    row++;
    if (s.kind === "tool") {
      rows.push(`<tr${s.isError ? ' class="error"' : ""}><td>${row}</td><td>${esc(s.name)}</td><td>${esc(target(s))}</td><td>${s.result.length.toLocaleString("en")} chars</td><td><details><summary>input and result</summary><pre>${esc(JSON.stringify(s.input, null, 2))}</pre><pre>${esc(s.result)}</pre></details></td></tr>`);
    } else {
      rows.push(`<tr class="${s.kind}"><td>${row}</td><td>${s.kind === "text" ? "Model text" : "Thinking"}</td><td colspan="3"><pre>${esc(s.text)}</pre></td></tr>`);
    }
  }

  return `<section>
<h1>${esc(name)}</h1>
<p class="meta">${calls.length} model calls · ${row} steps · models: ${esc(models || "unknown")} · largest context: ${maxContext.toLocaleString("en")} tokens</p>
<table><tbody>
${rows.join("\n")}
</tbody></table>
</section>`;
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
body{font:14px system-ui,sans-serif;margin:2rem;color:#1a1a1a}
section{margin-bottom:3rem}
table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #ddd;padding:.35rem .5rem;vertical-align:top}
tr.call td{background:#eef2f7;font-weight:600}tr.text td,tr.thinking td{background:#fffbea}tr.error td{background:#fdecec}
pre{white-space:pre-wrap;word-break:break-word;margin:.3rem 0;font-size:12px;max-height:30rem;overflow:auto}
.meta{color:#555;margin-bottom:1rem}
</style></head><body>
${body}
</body></html>
`;
}

// Every trace of a folder in one page, in file order: the triage first, then each bug analysis.
export function writeTracesPage(dir: string, out = join(dir, "traces.html")): string | undefined {
  const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().map((f) => join(dir, f));
  if (!files.length) return undefined;
  writeFileSync(out, page(basename(dir), files.map((f) => traceSection(basename(f, ".jsonl"), readTrace(f))).join("\n")));
  return out;
}

function readTrace(file: string): TraceEntry[] {
  return readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as TraceEntry);
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
  const input = positionals[0];
  if (!input) {
    console.error("Usage: node triage/trace-view.ts <trace.jsonl | folder of traces> [--out <file.html>]");
    process.exit(1);
  }
  let out: string | undefined;
  if (statSync(input).isDirectory()) out = writeTracesPage(input, values.out);
  else {
    out = values.out ?? input.replace(/\.jsonl$/, ".html");
    writeFileSync(out, renderTrace(basename(input, ".jsonl"), readTrace(input)));
  }
  if (!out) {
    console.error(`No .jsonl traces in ${input}`);
    process.exit(1);
  }
  console.log(`Saved to ${out}`);
}
