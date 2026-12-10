import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { FileTracker, trackerFromEnv } from "./backend.ts";

const tracker = new FileTracker(join(import.meta.dirname, "bugs.json"));

test("search ranks bugs by the words of the symptom", async () => {
  const found = await tracker.search("fee shows 3 decimals", "all");
  assert.equal(found[0].id, "BUG-12");
  assert.deepEqual(await tracker.search("fee decimals", "fixed"), []);
  assert.deepEqual(await tracker.search("nothing like this", "all"), []);
});

test("list filters by status and get ignores case", async () => {
  assert.deepEqual((await tracker.list("fixed")).map((b) => b.id), ["BUG-7"]);
  assert.equal((await tracker.get(" bug-12 "))?.status, "open");
  assert.equal(await tracker.get("BUG-99"), null);
});

test("the github backend needs a repository", () => {
  assert.throws(() => trackerFromEnv({ TRACKER: "github" }), /TRACKER_REPO/);
  assert.ok(trackerFromEnv({}) instanceof FileTracker);
});

test("the MCP server exposes three read-only tools and answers like the agent would see it", async () => {
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, "server.ts")] }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ["get_bug", "list_bugs", "search_bugs"]);
    assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));

    const result = await client.callTool({ name: "search_bugs", arguments: { query: "fee decimals" } });
    const text = (result.content as { type: string; text: string }[])[0].text;
    assert.match(text, /^<tracker-data>/);
    assert.match(text, /BUG-12/);

    const missing = await client.callTool({ name: "get_bug", arguments: { id: "BUG-99" } });
    assert.match((missing.content as { text: string }[])[0].text, /No bug with id BUG-99/);
  } finally {
    await client.close();
  }
});
