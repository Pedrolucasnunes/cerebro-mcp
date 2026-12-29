// A throwaway Worker for PR 5c (spec §12). When the server announces `tools: { listChanged: false }`, do
// Claude in the browser and Claude Code stop opening `subscriptions/listen`, or do they open it again
// each time it closes, in a loop?
//
//   npx wrangler deploy --config scripts/listen-test/wrangler.jsonc --define LIST_CHANGED:true
//   npx wrangler deploy --config scripts/listen-test/wrangler.jsonc --define LIST_CHANGED:false
//
// - To a client, it's like the real Worker (src/index.ts and src/server.ts): the same route, SDK and
//   handler, and a new server for each request. Its name and its tool are different.
// - It can't reach the notes or the index: it has no binding, no var and no secret (wrangler.jsonc).
// - This folder leaves the repo before the merge, and the Worker is deleted after the test.

import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { bearerToken } from "../../src/secrets";

/** What this version announces. `--define` writes it in the code at deploy time, because a var would be a binding. */
declare const LIST_CHANGED: boolean;
// Read here, at startup, so a deploy without `--define` fails instead of publishing a Worker that breaks on each request.
const listChanged = LIST_CHANGED;

const MCP_PATH = "/mcp";

export default {
	async fetch(request, env, ctx): Promise<Response> {
		// The same 404 as the real Worker without a token, so the connector is added in the same way. Any token
		// will do, because there's nothing to protect here.
		if (new URL(request.url).pathname !== MCP_PATH || bearerToken(request) === undefined) {
			return new Response("Not Found", { status: 404 });
		}
		// Also like the real one: the server's code never gets the token, not even a made-up one.
		const headers = new Headers(request.headers);
		headers.delete("Authorization");
		return createMcpHandler(createTestServer, { route: MCP_PATH })(new Request(request, { headers }), env, ctx);
	},
} satisfies ExportedHandler;

function createTestServer(): McpServer {
	const server = new McpServer({ name: "cerebro-listen-test", version: "0.1.0" }, { capabilities: { tools: { listChanged } } });
	// Its answer shows, in the conversation, which version is live.
	server.registerTool(
		"listen_test_status",
		{
			title: "Listen test status",
			description: "Says which version of the listen test answered. It takes nothing, and changes nothing.",
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		() => ({ content: [{ type: "text", text: `listChanged: ${listChanged}` }] }),
	);
	return server;
}
