// Checks one stage output against its JSON schema and the rules in validate.ts.
// The pipeline gets the schema from --json-schema; a session does not, so it checks the same schema files here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Failure } from "./collect.ts";
import { validateBugAnalysis, validateTriage, type BugAnalysis, type Triage } from "./validate.ts";

export type Stage = "triage" | "bug-analysis";

const SCHEMAS = join(import.meta.dirname, "schemas");
const schemaOf = (stage: Stage) => z.fromJSONSchema(JSON.parse(readFileSync(join(SCHEMAS, `${stage}.schema.json`), "utf8")));

export function checkStageOutput(stage: Stage, data: unknown, failures: Failure[]): string[] {
  const parsed = schemaOf(stage).safeParse(data);
  if (!parsed.success) return parsed.error.issues.map((i) => `schema: ${i.path.join(".") || "(root)"}: ${i.message}`);
  return stage === "triage" ? validateTriage(data as Triage, failures) : validateBugAnalysis(data as BugAnalysis);
}

// The model may wrap the JSON in a fenced block, or write a sentence before it. Take the block if there
// is one; otherwise the JSON that starts on the last line beginning with "{" that parses.
export function parseJsonFromText(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) return JSON.parse(fenced[1]);
  try {
    return JSON.parse(text);
  } catch (error) {
    const starts = [...text.matchAll(/(^|\n)\{/g)].map((m) => m.index + m[1].length).reverse();
    for (const start of starts) {
      try {
        return JSON.parse(text.slice(start));
      } catch {}
    }
    throw error;
  }
}
