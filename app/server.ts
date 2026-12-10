// Remittance app: quote and send USD -> MXN transfers.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { quote, validateAmount } from "./pricing.ts";

const PORT = Number(process.env.APP_PORT ?? 4000);
const RATE_URL = process.env.RATE_URL ?? "http://localhost:4001";
const LOG_FILE = process.env.LOG_FILE ?? "artifacts/app.log";
const INDEX_HTML = readFileSync(join(import.meta.dirname, "public", "index.html"), "utf8");

type Transfer = { id: string; amountUsd: number; recipient: string; fee: number; receiveMxn: number; status: string };
const transfersByKey = new Map<string, Transfer>();

mkdirSync(dirname(LOG_FILE), { recursive: true });
function log(level: "INFO" | "WARN" | "ERROR", requestId: string, message: string, data: Record<string, unknown> = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, requestId, service: "remittance-api", message, ...data });
  appendFileSync(LOG_FILE, line + "\n");
}

async function getRate(requestId: string): Promise<number> {
  const url = `${RATE_URL}/rate?from=USD&to=MXN`;
  const started = Date.now();
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`rate service responded ${res.status}`);
    const body = (await res.json()) as { rate: number };
    log("INFO", requestId, "rate fetched", { rate: body.rate, durationMs: Date.now() - started });
    return body.rate;
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).message;
    log("ERROR", requestId, "rate lookup failed", { url, cause });
    throw new Error("rate service unavailable");
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

createServer(async (req, res) => {
  const requestId = randomUUID().slice(0, 8);
  const path = req.url ?? "/";
  try {
    if (req.method === "GET" && path === "/") {
      res.writeHead(200, { "content-type": "text/html" }).end(INDEX_HTML);
      return;
    }

    if (req.method === "POST" && path === "/api/quote") {
      const { amountUsd } = await readJson(req);
      const invalid = validateAmount(amountUsd);
      if (invalid) {
        log("WARN", requestId, "quote rejected", { amountUsd, reason: invalid });
        return send(res, 400, { error: invalid });
      }
      const result = quote(amountUsd as number, await getRate(requestId));
      log("INFO", requestId, "quote created", result);
      return send(res, 200, result);
    }

    if (req.method === "POST" && path === "/api/transfers") {
      const key = req.headers["idempotency-key"];
      if (typeof key !== "string" || key === "") return send(res, 400, { error: "Idempotency-Key header is required" });

      const existing = transfersByKey.get(key);
      if (existing) {
        log("INFO", requestId, "transfer replayed", { idempotencyKey: key, transferId: existing.id });
        return send(res, 200, existing);
      }

      const { amountUsd, recipient } = await readJson(req);
      const invalid = validateAmount(amountUsd) ?? (typeof recipient === "string" && recipient.trim() ? null : "recipient is required");
      if (invalid) {
        log("WARN", requestId, "transfer rejected", { amountUsd, reason: invalid });
        return send(res, 400, { error: invalid });
      }
      const q = quote(amountUsd as number, await getRate(requestId));
      const transfer: Transfer = { id: `tr_${randomUUID().slice(0, 8)}`, amountUsd: q.amountUsd, recipient: recipient as string, fee: q.fee, receiveMxn: q.receiveMxn, status: "completed" };
      transfersByKey.set(key, transfer);
      log("INFO", requestId, "transfer created", { idempotencyKey: key, ...transfer });
      return send(res, 201, transfer);
    }

    send(res, 404, { error: "not found" });
  } catch (err) {
    const message = (err as Error).message;
    log("ERROR", requestId, "request failed", { path, error: message });
    send(res, message === "rate service unavailable" ? 503 : 500, { error: message });
  }
}).listen(PORT, () => console.log(`remittance app listening on ${PORT}`));
