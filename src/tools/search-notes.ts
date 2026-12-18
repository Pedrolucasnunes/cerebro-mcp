import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { embed } from "../embeddings";
import type { ToolEnv } from "../env";
import { CLOSEST_CHUNKS, bestPerNote } from "../search";
import { toolError } from "./results";

/** How many notes a search returns when the model doesn't say (spec §3). */
const DEFAULT_LIMIT = 5;

export function registerSearchNotes(server: McpServer, env: ToolEnv): void {
	server.registerTool(
		"search_notes",
		{
			title: "Search notes",
			// Spec §3, word for word: the model reads it to choose a tool.
			description:
				"Searches my notes by meaning and returns, per note, the best passage and its section. Use it before answering anything about my projects, decisions, studies or ideas. The closest notes always come back, even when none is relevant: judge them before using them. To read a whole note, call read_note.",
			inputSchema: z.object({
				query: z.string().min(1).describe("What to look for, in any words: a question or a topic, e.g. 'o que eu decidi sobre o plano grátis?'."),
				limit: z.number().int().min(1).max(10).optional().describe("How many notes to return, from 1 to 10. Leave it out for 5."),
			}),
			// The shape of the structured result, which scripts read and clients check (spec §5.4, ADR 013).
			// The MCP SDK refuses to send a result that doesn't match it.
			outputSchema: z.object({
				results: z
					.array(
						z.object({
							path: z.string().describe("The note's path, as read_note takes it."),
							heading: z.string().describe("The heading of the passage's section, or the note's title for text before its first heading."),
							score: z
								.number()
								.describe("How close the passage is to the query: their cosine similarity as Vectorize approximates it, from -1 to 1. Higher is closer."),
							text: z.string().describe("The passage, up to its first 1,000 characters."),
						}),
					)
					.describe("The closest notes, closest first, each with its closest passage. Fewer than asked for when the closest passages all come from fewer notes."),
			}),
			// Hints for clients (spec §3), not a security control: it only reads, and only the notes' index.
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ query, limit = DEFAULT_LIMIT }) => {
			// The query is content (NFR7): nothing here logs it, and no message of ours repeats it. A
			// failure is a tool error for the model to explain, and nothing tries again (spec §10).
			let vector: number[];
			try {
				// As it came: bge-m3 needs no instruction in front of a query (spec §5.4).
				[vector] = await embed(env.AI, [query]);
			} catch (error) {
				return toolError(`Couldn't search: Workers AI couldn't embed the query (${reasonOf(error)}). Try again in a moment.`);
			}

			let matches: VectorizeMatch[];
			try {
				// With "all" the metadata names each passage's note; the values stay out (ADR 012).
				const answer = await env.VECTORS.query(vector, { topK: CLOSEST_CHUNKS, returnMetadata: "all" });
				matches = answer.matches;
			} catch (error) {
				return toolError(`Couldn't search: Vectorize couldn't find the closest passages (${reasonOf(error)}). Try again in a moment.`);
			}

			const output = { results: bestPerNote(matches, limit) };
			// The same JSON twice: MCP asks a tool with structured content to send it as text too, for
			// clients that read only the text (ADR 013).
			return { content: [{ type: "text" as const, text: JSON.stringify(output) }], structuredContent: output };
		},
	);
}

/** What an error says, for the tool's answer. Only the client that searched sees it, and nothing logs it. */
function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
