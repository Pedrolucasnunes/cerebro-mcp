import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToolEnv } from "../env";
import { GitHubError, createFile, readFile, replaceFile } from "../github";
import { writeProblem } from "../paths";
import { MISSING_GITHUB_TOKEN, gitHubFailure, notesRepo, toolError, written } from "./results";

export function registerWriteNote(server: McpServer, env: ToolEnv): void {
	server.registerTool(
		"write_note",
		{
			title: "Write a note",
			description:
				"Writes a note whole: creates it, or replaces everything in it with the text given. To change one passage, use edit_note; to keep an idea or a decision, use save_idea or record_decision. The path must be a note: a .md file, with no folder or file name starting with '.', at most 200 characters.",
			inputSchema: z.object({
				path: z.string().describe("The note's path, e.g. 'projetos/cerebro-mcp.md'."),
				content: z.string().describe("The note's whole new text, in Markdown."),
			}),
			// Hints for clients (spec §3): it can replace a note's text, so clients may ask first.
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		},
		async ({ path, content }) => {
			const problem = writeProblem(path);
			if (problem) {
				return toolError(`Can't write "${path}": ${problem}.`);
			}
			const repo = notesRepo(env);
			if (!repo) {
				return toolError(MISSING_GITHUB_TOKEN);
			}

			const message = `write_note: ${path}`;
			try {
				// The version on the branch right now, which this write replaces whole (spec §6).
				const current = await readFile(repo, path);
				const commit = current
					? await replaceFile(repo, path, content, message, current.sha)
					: await createFile(repo, path, content, message);
				if (!commit) {
					return toolError(`Someone created ${path} at the same moment, so nothing was written. Read it, then try again.`);
				}
				return written(`Saved: ${path} (commit ${commit.slice(0, 7)})`);
			} catch (error) {
				// 409: the note changed after the read above, or another write reached GitHub at that moment.
				if (error instanceof GitHubError && error.status === 409) {
					return toolError(
						`${path} changed, or another write reached GitHub at the same moment, so nothing was written. Read it, then try again.`,
					);
				}
				if (error instanceof GitHubError) {
					return gitHubFailure(`write ${path}`, error);
				}
				// A network failure, say: the MCP SDK answers with a tool error carrying its message.
				throw error;
			}
		},
	);
}
