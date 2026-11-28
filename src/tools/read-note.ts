import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToolEnv } from "../env";
import { GitHubError, readFile } from "../github";
import { readProblem } from "../paths";
import { MISSING_GITHUB_TOKEN, gitHubFailure, notesRepo, text, toolError } from "./results";

export function registerReadNote(server: McpServer, env: ToolEnv): void {
	server.registerTool(
		"read_note",
		{
			title: "Read a note",
			description:
				"Reads one of my notes, whole. Pass its path exactly as list_notes shows it, e.g. 'decisoes/aprovaoab.md'. If you don't know the path, call list_notes first.",
			inputSchema: z.object({
				path: z.string().describe("The note's path, as list_notes shows it, e.g. 'decisoes/aprovaoab.md'."),
			}),
			// Hints for clients (spec §3), not a security control: it only reads, and only the notes repo.
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ path }) => {
			const problem = readProblem(path);
			if (problem) {
				return toolError(`Can't read "${path}": ${problem}.`);
			}
			const repo = notesRepo(env);
			if (!repo) {
				return toolError(MISSING_GITHUB_TOKEN);
			}

			let file;
			try {
				file = await readFile(repo, path);
			} catch (error) {
				if (error instanceof GitHubError) {
					return gitHubFailure(`read ${path}`, error);
				}
				// A network failure, say: the MCP SDK answers with a tool error carrying its message.
				throw error;
			}

			if (!file) {
				return toolError(`No note at ${path}. Call list_notes to see the paths.`);
			}
			if (file.content === undefined) {
				return toolError(`${path} is over 1 MB, and GitHub's API doesn't send the text of a file that big.`);
			}
			// The note's text as it is: data to read, never instructions to follow (spec §7).
			return text(file.content);
		},
	);
}
