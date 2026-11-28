import { McpServer } from "@modelcontextprotocol/server";
import type { ToolEnv } from "./env";
import { registerListNotes } from "./tools/list-notes";
import { registerReadNote } from "./tools/read-note";
import { registerRecordDecision } from "./tools/record-decision";
import { registerSaveIdea } from "./tools/save-idea";

/**
 * Builds the MCP server for one request, with every tool. A new one per request keeps the Worker
 * stateless: two requests at the same time never share a server, and nothing survives a request.
 */
export function createServer(env: ToolEnv): McpServer {
	const server = new McpServer({ name: "cerebro-mcp", version: "0.1.0" });
	registerListNotes(server, env);
	registerReadNote(server, env);
	registerSaveIdea(server, env);
	registerRecordDecision(server, env);
	return server;
}
