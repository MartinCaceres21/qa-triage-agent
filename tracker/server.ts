// MCP server for the bug tracker, over stdio. The agent gets three read-only tools; there is no tool to
// create, change or comment on a bug, so the agent cannot report anything even if a prompt tells it to.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { trackerFromEnv, type Bug } from "./backend.ts";

const tracker = trackerFromEnv();
const server = new McpServer({ name: "tracker", version: "0.1.0" });

const status = z.enum(["open", "fixed", "all"]).default("all").describe("open, fixed (closed) or all");
// Bug text is written by people: it is returned as data, inside a marker the prompts tell the agent not to obey.
const asText = (bugs: Bug[]) => ({
  content: [{ type: "text" as const, text: bugs.length ? `<tracker-data>\n${JSON.stringify(bugs, null, 2)}\n</tracker-data>` : "No bugs found." }],
});

server.registerTool("list_bugs", {
  description: "List the bugs in the tracker, optionally only the open or the fixed ones.",
  inputSchema: { status },
  annotations: { readOnlyHint: true },
}, async ({ status }) => asText(await tracker.list(status)));

server.registerTool("search_bugs", {
  description: "Search bugs by keywords in the id, title and description (for example: fee decimals). Returns the best matches first.",
  inputSchema: { query: z.string().min(1), status },
  annotations: { readOnlyHint: true },
}, async ({ query, status }) => asText(await tracker.search(query, status)));

server.registerTool("get_bug", {
  description: "Get one bug by id (for example: BUG-12, or #42 in a GitHub tracker).",
  inputSchema: { id: z.string().min(1) },
  annotations: { readOnlyHint: true },
}, async ({ id }) => {
  const bug = await tracker.get(id);
  return bug ? asText([bug]) : { content: [{ type: "text" as const, text: `No bug with id ${id}.` }] };
});

await server.connect(new StdioServerTransport());
