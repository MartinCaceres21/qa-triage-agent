// Exchange-rate service. Runs as its own process, like an external dependency would.
import { createServer } from "node:http";

const PORT = Number(process.env.RATE_PORT ?? 4001);
const RATES: Record<string, number> = { "USD-MXN": 18 };

createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  if (url.pathname !== "/rate") {
    res.writeHead(404).end();
    return;
  }
  const pair = `${url.searchParams.get("from")}-${url.searchParams.get("to")}`;
  const rate = RATES[pair];
  // Network jitter of a real dependency: 0 to 300 ms.
  setTimeout(() => {
    if (rate === undefined) {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: `unknown pair ${pair}` }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ rate }));
  }, Math.random() * 300);
}).listen(PORT, () => console.log(`rate-service listening on ${PORT}`));
