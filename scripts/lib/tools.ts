/**
 * The scripts' calls to the server's tools, through the official MCP client. Search's paths come from
 * its structured results (ADR 013); the other tools answer in the words spec §3 gives them.
 */
import type { CallToolResult, Client } from "@modelcontextprotocol/client";

/** A tool answered with an error. The message is the tool's own. */
export class ToolError extends Error {}

/**
 * A request to the Worker failed, and the message says why (connect.ts): the network's error code, or
 * what a 404 means. The MCP SDK's own errors around it can hide that, so messageOf looks for it first.
 */
export class RequestError extends Error {}

/** Calls tool `name` with `args` and gives the text of its answer, or throws ToolError when it failed. */
export async function callTool(client: Client, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
	const result = await client.callTool({ name, arguments: args }, { signal });
	if (result.isError) {
		throw new ToolError(textOf(result));
	}
	return textOf(result);
}

/** The notes whose path starts with `prefix` (every note without it), from list_notes. */
export async function listNotes(client: Client, prefix?: string, signal?: AbortSignal): Promise<string[]> {
	return notesFromList(await callTool(client, "list_notes", prefix === undefined ? {} : { prefix }, signal));
}

/** The paths in list_notes' answer: one per line, or none when it says no note matched (spec §3). */
export function notesFromList(text: string): string[] {
	if (text.startsWith("No note's path starts with ") || text.endsWith(" has no notes yet.")) {
		return [];
	}
	return text.split("\n").filter((line) => line !== "");
}

/**
 * The path in save_idea's answer, "Saved: <path> (commit <sha>)…" (spec §3), or undefined in any other
 * answer. save_idea picks the name, adding -2 and up when it's taken, so only its answer says it.
 */
export function savedPath(text: string): string | undefined {
	return /^Saved: (.+) \(commit [0-9a-f]+\)/.exec(text)?.[1];
}

/**
 * The paths of the notes search_notes finds for `query`, closest first, read from its structured
 * results. `limit` is search's own: 5 when it's left out (spec §3).
 */
export async function searchPaths(client: Client, query: string, limit?: number, signal?: AbortSignal): Promise<string[]> {
	const result = await client.callTool({ name: "search_notes", arguments: limit === undefined ? { query } : { query, limit } }, { signal });
	if (result.isError) {
		throw new ToolError(textOf(result));
	}
	// The client already checked the result against search_notes' outputSchema, since the scripts list
	// the tools first (ADR 013). This only tells TypeScript what it holds.
	const structured = result.structuredContent as { results?: { path: string }[] } | undefined;
	if (!Array.isArray(structured?.results)) {
		throw new Error("search_notes answered without its structured results.");
	}
	return structured.results.map((note) => note.path);
}

/**
 * What an error says, for a message on the terminal, or why a request failed when one did underneath it.
 * That drops the words of the errors around a RequestError, so code that adds context to an error puts
 * `messageOf(error)` in its own message, as `labeled` does in measure.ts, rather than passing the error
 * as its cause.
 */
export function messageOf(error: unknown): string {
	// The SDK keeps the error that made a request fail as the cause of its own, which says less.
	for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
		if (cause instanceof RequestError) {
			return cause.message;
		}
	}
	return error instanceof Error ? error.message : String(error);
}

/** The text of a tool's answer: its text blocks, joined. Every tool here answers with one. */
function textOf(result: CallToolResult): string {
	return result.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}
