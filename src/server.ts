import { McpServer } from "@modelcontextprotocol/server";
import { version } from "../package.json";
import type { ToolEnv } from "./env";
import { registerDeleteNote } from "./tools/delete-note";
import { registerEditNote } from "./tools/edit-note";
import { registerListNotes } from "./tools/list-notes";
import { registerReadNote } from "./tools/read-note";
import { registerRecordDecision } from "./tools/record-decision";
import { registerSaveIdea } from "./tools/save-idea";
import { registerSearchNotes } from "./tools/search-notes";
import { registerWriteNote } from "./tools/write-note";

/**
 * Builds the MCP server for one request, with every tool (spec §3). A new one per request keeps the
 * Worker stateless: two requests at the same time never share a server, and nothing survives a
 * request.
 */
export function createServer(env: ToolEnv): McpServer {
	const server = new McpServer(
		{ name: "cerebro-mcp", version },
		// The tools change only in a deploy, so there's never a change to announce. By default the SDK
		// promises to announce them, and clients keep a request open for minutes, waiting (ADR 017).
		{ capabilities: { tools: { listChanged: false } } },
	);
	registerListNotes(server, env);
	registerReadNote(server, env);
	registerSearchNotes(server, env);
	registerSaveIdea(server, env);
	registerRecordDecision(server, env);
	registerWriteNote(server, env);
	registerEditNote(server, env);
	registerDeleteNote(server, env);
	return server;
}
