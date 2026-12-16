import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToolEnv } from "../env";
import { GitHubError, readFile, replaceFile } from "../github";
import { writeProblem } from "../paths";
import { MISSING_GITHUB_TOKEN, gitHubFailure, notesRepo, toolError, written } from "./results";

export function registerEditNote(server: McpServer, env: ToolEnv): void {
	server.registerTool(
		"edit_note",
		{
			title: "Edit a passage of a note",
			description:
				"Replaces one passage of a note: old_text must appear exactly once in it, and becomes new_text. An empty new_text deletes the passage. Read the note with read_note first, and copy old_text exactly, spaces and line breaks included.",
			inputSchema: z.object({
				path: z.string().describe("The note's path, as list_notes shows it."),
				// At least one character: "" is found at every position, so it can't name one passage.
				old_text: z.string().min(1).describe("The passage to replace, exactly as it is in the note. It must appear once."),
				new_text: z.string().describe("What replaces it. Leave it empty to delete the passage."),
			}),
			// Hints for clients (spec §3): it changes a note's text, so clients may ask first.
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		},
		async ({ path, old_text: oldText, new_text: newText }) => {
			const problem = writeProblem(path);
			if (problem) {
				return toolError(`Can't edit "${path}": ${problem}.`);
			}
			const repo = notesRepo(env);
			if (!repo) {
				return toolError(MISSING_GITHUB_TOKEN);
			}

			try {
				// The text and its sha together, so the write fails if the note changes after this (spec §6).
				const file = await readFile(repo, path);
				if (!file) {
					return toolError(`No note at ${path}, so nothing was changed. Call list_notes to see the paths.`);
				}
				if (file.content === undefined) {
					return toolError(`${path} is over 1 MB, and GitHub's API doesn't send the text of a file that big.`);
				}
				const count = occurrences(file.content, oldText);
				if (count === 0) {
					return toolError(
						`old_text isn't in ${path}, so nothing was changed. Read the note again, and copy it exactly, spaces and line breaks included.`,
					);
				}
				if (count > 1) {
					return toolError(
						`old_text appears ${count} times in ${path}, so nothing was changed. It must appear exactly once: read the note again, and copy more of the text around the passage.`,
					);
				}
				// slice(), not replace(): replace() would read "$&" and "$$" in new_text as patterns.
				const start = file.content.indexOf(oldText);
				const edited = file.content.slice(0, start) + newText + file.content.slice(start + oldText.length);
				await replaceFile(repo, path, edited, `edit_note: ${path}`, file.sha);
				return written(`Edited: ${path}`);
			} catch (error) {
				// 409: the note changed after it was read (spec §6), or another write reached GitHub at that moment.
				if (error instanceof GitHubError && error.status === 409) {
					return toolError(
						`${path} changed after it was read, or another write reached GitHub at the same moment, so nothing was written: read it again, then retry the edit.`,
					);
				}
				if (error instanceof GitHubError) {
					return gitHubFailure(`edit ${path}`, error);
				}
				// A network failure, say: the MCP SDK answers with a tool error carrying its message.
				throw error;
			}
		},
	);
}

/** How many times `part` appears in `content`, overlaps included: "aa" appears twice in "aaa". */
function occurrences(content: string, part: string): number {
	// indexOf finds "" everywhere, and keeps finding it at the end, so the loop would never stop.
	// The input schema already refuses an empty old_text: this keeps a slip there from hanging.
	if (part === "") {
		return 0;
	}
	let count = 0;
	for (let at = content.indexOf(part); at !== -1; at = content.indexOf(part, at + 1)) {
		count += 1;
	}
	return count;
}
