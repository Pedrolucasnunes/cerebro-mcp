import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { dateIn } from "../dates";
import { appendDecision } from "../decisions";
import type { ToolEnv } from "../env";
import { GitHubError, createFile, readFile, replaceFile } from "../github";
import { writeProblem } from "../paths";
import { slugify } from "../slugs";
import { MISSING_GITHUB_TOKEN, gitHubFailure, notesRepo, toolError, written } from "./results";

/** How many times record_decision tries again when the log changed in between (spec §5.5). */
const MAX_RETRIES = 3;

export function registerRecordDecision(server: McpServer, env: ToolEnv): void {
	server.registerTool(
		"record_decision",
		{
			title: "Record a decision",
			// Spec §3's wording: the model reads it to choose the tool.
			description:
				"Records a decision about a project, with its reason, as a dated entry in decisoes/<project>.md. Use it when I state a decision ('decidi…', 'vamos com…'). Keep the project name consistent: call list_notes with prefix 'decisoes/' to see the existing ones.",
			inputSchema: z.object({
				project: z.string().min(1).describe("The project's name, e.g. 'AprovaOAB MCP'. Its slug names the log."),
				decision: z.string().min(1).describe("The decision, in one line: it becomes the entry's heading."),
				reason: z.string().min(1).describe("Why it was decided, in Markdown."),
			}),
			// Hints for clients (spec §3): it adds an entry, and never changes or deletes what's there.
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		async ({ project, decision, reason }) => {
			const slug = slugify(project);
			if (!slug) {
				return toolError("The project name needs letters or digits.");
			}
			const path = `decisoes/${slug}.md`;
			// A slug has only a-z, 0-9 and "-", but it can still be a name Windows reserves: "aux" (spec §3).
			const problem = writeProblem(path);
			if (problem) {
				// The project's new name must be the same every time, or its decisions split into several logs (ADR 007).
				return toolError(
					`Can't record the decision in ${path}: ${problem}. Here, add a word to the project's name, such as "${project} app", and use that name every time, so its decisions stay in one log.`,
				);
			}
			const repo = notesRepo(env);
			if (!repo) {
				return toolError(MISSING_GITHUB_TOKEN);
			}

			const message = `record_decision: ${path}`;
			const entry = { project, date: dateIn(env.TIMEZONE, new Date()), decision, reason };
			try {
				for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
					// Read the log and its sha together, then write against that sha (spec §5.5).
					const log = await readFile(repo, path);
					if (log && log.content === undefined) {
						return toolError(`${path} is over 1 MB, and GitHub's API doesn't send the text of a file that big.`);
					}
					const updated = appendDecision(log?.content, entry);
					try {
						// No log yet: create it, unless another agent just did. Else replace the version read.
						const commit = log ? await replaceFile(repo, path, updated, message, log.sha) : await createFile(repo, path, updated, message);
						if (commit) {
							return written(`Recorded in ${path}`);
						}
					} catch (error) {
						// 409: the log changed after it was read, or another write reached GitHub at that moment.
						if (!(error instanceof GitHubError && error.status === 409)) {
							throw error;
						}
					}
					// Read again, and append to the newer version: that keeps both entries (spec §5.5).
				}
			} catch (error) {
				if (error instanceof GitHubError) {
					return gitHubFailure(`record the decision in ${path}`, error);
				}
				// A network failure, say: the MCP SDK answers with a tool error carrying its message.
				throw error;
			}
			return toolError(
				`Couldn't record the decision: ${path} kept changing, or other writes kept reaching GitHub at the same moment (${MAX_RETRIES} retries). Try again in a moment.`,
			);
		},
	);
}
