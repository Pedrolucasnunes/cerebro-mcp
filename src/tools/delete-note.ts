import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToolEnv } from "../env";
import { GitHubError, deleteFile, readFile } from "../github";
import { readProblem } from "../paths";
import { MISSING_GITHUB_TOKEN, gitHubFailure, notesRepo, text, toolError } from "./results";

export function registerDeleteNote(server: McpServer, env: ToolEnv): void {
	server.registerTool(
		"delete_note",
		{
			title: "Delete a note",
			description:
				"Deletes one of my notes. It stays in the Git history, so it can be brought back. Pass its path exactly as list_notes shows it.",
			inputSchema: z.object({
				path: z.string().describe("The note's path, as list_notes shows it."),
			}),
			// Hints for clients (spec §3): it destroys, and deleting twice has the same effect as once.
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
		},
		async ({ path }) => {
			// Only the read rules: a delete creates no name, and deleting is how to get rid of a note whose
			// name breaks the write rules (spec §3). What guards a delete is my approval in the app, which
			// knows to ask because the tool is marked destructive.
			const problem = readProblem(path);
			if (problem) {
				return toolError(`Can't delete "${path}": ${problem}.`);
			}
			const repo = notesRepo(env);
			if (!repo) {
				return toolError(MISSING_GITHUB_TOKEN);
			}

			const noNote = toolError(`No note at ${path}, so nothing was deleted. Call list_notes to see the paths.`);
			try {
				// The version on the branch right now, which is what gets deleted (spec §6).
				const file = await readFile(repo, path);
				if (!file) {
					return noNote;
				}
				await deleteFile(repo, path, `delete_note: ${path}`, file.sha);
				return text(`Deleted: ${path}`);
			} catch (error) {
				// 404: another agent deleted it at the same moment, which leaves the same result.
				if (error instanceof GitHubError && error.status === 404) {
					return noNote;
				}
				// 409: the note changed after it was read, or another write reached GitHub at that moment.
				if (error instanceof GitHubError && error.status === 409) {
					return toolError(
						`${path} changed, or another write reached GitHub at the same moment, so nothing was deleted. Read it, then try again.`,
					);
				}
				if (error instanceof GitHubError) {
					return gitHubFailure(`delete ${path}`, error);
				}
				// A network failure, say: the MCP SDK answers with a tool error carrying its message.
				throw error;
			}
		},
	);
}
