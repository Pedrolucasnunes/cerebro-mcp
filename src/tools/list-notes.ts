import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToolEnv } from "../env";
import { GitHubError, listFiles } from "../github";
import { isNote } from "../notes";
import { MISSING_GITHUB_TOKEN, hint, notesRepo, text, toolError } from "./results";

export function registerListNotes(server: McpServer, env: ToolEnv): void {
	server.registerTool(
		"list_notes",
		{
			title: "List notes",
			description:
				"Lists the paths of my Markdown notes. Pass a prefix to list only some of them: a folder such as 'decisoes/', or the start of a path such as 'ideias/2026-11'. Use it to find a note's path, or to see which projects already have a decision log.",
			inputSchema: z.object({
				prefix: z
					.string()
					.max(200)
					.optional()
					.describe("Only notes whose path starts with this text, e.g. 'decisoes/'. Leave it out to list every note."),
			}),
			// Hints for clients (spec §3), not a security control: it only reads, and only the notes repo.
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ prefix = "" }) => {
			const repo = notesRepo(env);
			if (!repo) {
				return toolError(MISSING_GITHUB_TOKEN);
			}

			let files: string[];
			try {
				files = await listFiles(repo);
			} catch (error) {
				if (error instanceof GitHubError) {
					return toolError(`Couldn't list the notes: ${error.message}. ${hint(error.status)}`);
				}
				// Anything else, such as a network failure, goes up to the MCP SDK, which answers the client
				// with a tool error carrying the error's message. Nothing is logged.
				throw error;
			}

			const notes = files.filter((path) => isNote(path) && path.startsWith(prefix));
			if (notes.length > 0) {
				return text(notes.join("\n"));
			}
			return text(prefix ? `No note's path starts with "${prefix}".` : `${env.NOTES_REPO} has no notes yet.`);
		},
	);
}
