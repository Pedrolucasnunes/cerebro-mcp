import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { dateIn } from "../dates";
import type { ToolEnv } from "../env";
import { GitHubError, createFile } from "../github";
import { heading } from "../markdown";
import { slugify } from "../slugs";
import { MISSING_GITHUB_TOKEN, gitHubFailure, notesRepo, toolError, written } from "./results";

/** How many names save_idea tries for one idea: the first, then -2 to -20 (spec §3). */
const MAX_NAMES = 20;

export function registerSaveIdea(server: McpServer, env: ToolEnv): void {
	server.registerTool(
		"save_idea",
		{
			title: "Save an idea",
			// Spec §3's wording: the model reads it to choose the tool.
			description:
				"Saves a new idea as a dated note in ideias/. Use it when I say 'salva essa ideia' or share an idea to keep. Never overwrites another idea.",
			inputSchema: z.object({
				title: z.string().min(1).describe("A short title for the idea. It names the file and heads the note."),
				content: z.string().min(1).describe("The idea itself, in Markdown."),
			}),
			// Hints for clients (spec §3): it creates a note, and never changes or deletes one.
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		async ({ title, content }) => {
			const repo = notesRepo(env);
			if (!repo) {
				return toolError(MISSING_GITHUB_TOKEN);
			}

			// Made of a date and a slug, so the path always passes the write rules (spec §3): a name
			// that starts with the date can't be one Windows reserves, such as "con".
			const base = `ideias/${dateIn(env.TIMEZONE, new Date())}-${slugify(title) || "sem-titulo"}`;
			const note = `${heading(1, title)}\n\n${content.trim()}\n`;

			let path = `${base}.md`;
			try {
				for (let n = 1; n <= MAX_NAMES; n++) {
					path = n === 1 ? `${base}.md` : `${base}-${n}.md`;
					// createFile never overwrites: it gives undefined when the name is taken.
					const commit = await createFile(repo, path, note, `save_idea: ${path}`);
					if (commit) {
						return written(`Saved: ${path} (commit ${commit.slice(0, 7)})`);
					}
				}
			} catch (error) {
				if (error instanceof GitHubError) {
					return gitHubFailure(`save the idea as ${path}`, error);
				}
				// A network failure, say: the MCP SDK answers with a tool error carrying its message.
				throw error;
			}
			return toolError(
				`Couldn't save the idea: ${base}.md and ${base}-2.md to ${base}-${MAX_NAMES}.md already exist. Use another title.`,
			);
		},
	);
}
