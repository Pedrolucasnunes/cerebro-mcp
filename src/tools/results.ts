/**
 * What the tools share: how they answer, and how they find the notes repo.
 *
 * A tool answers with one text block. When it couldn't do its job, the block is flagged as an error:
 * that's a normal answer for the model to read and explain, not an exception, and it never carries a
 * secret.
 */
import type { ToolEnv } from "../env";
import type { GitHubError, NotesRepo } from "../github";

export function text(message: string) {
	return { content: [{ type: "text" as const, text: message }] };
}

export function toolError(message: string) {
	return { content: [{ type: "text" as const, text: message }], isError: true };
}

/**
 * The answer to a write that worked: what it did, then that search catches up. Tools never index: the
 * push webhook does, seconds after the commit, and Vectorize applies the change after that, which took
 * minutes in the one session measured so far (spec §3, §6). So the model knows a search right now may
 * not show it yet. "A couple of minutes" stays until spec §11.2 measures how long search takes to
 * catch up after a write and after a delete (PR 5).
 */
export function written(message: string) {
	return text(`${message}. Search catches up within a couple of minutes.`);
}

/** The answer while GITHUB_TOKEN isn't set, so GitHub never gets an empty token. */
export const MISSING_GITHUB_TOKEN = "The GITHUB_TOKEN secret isn't set. Set it with `npx wrangler secret put GITHUB_TOKEN`.";

/** The notes repo from wrangler.jsonc, with the GITHUB_TOKEN secret; undefined until the secret is set. */
export function notesRepo(env: ToolEnv): NotesRepo | undefined {
	return env.GITHUB_TOKEN ? { repo: env.NOTES_REPO, branch: env.NOTES_BRANCH, token: env.GITHUB_TOKEN } : undefined;
}

/** A GitHub error as the tool's answer: what failed, GitHub's status, and what to check. */
export function gitHubFailure(action: string, error: GitHubError) {
	return toolError(`Couldn't ${action}: ${error.message}. ${hint(error.status)}`);
}

/** What to check or do next, for each kind of GitHub error. */
function hint(status: number): string {
	if (status === 401) return "The GITHUB_TOKEN secret is wrong or expired.";
	// GitHub also answers 403 when it limits how fast a token can make requests.
	if (status === 403) return "The GITHUB_TOKEN secret may lack Contents read and write access to NOTES_REPO, or GitHub is limiting requests for a while.";
	if (status === 404) return "Check NOTES_REPO and NOTES_BRANCH in wrangler.jsonc, and that the token can read that repo.";
	// 422 is about the request itself, so sending it again gets the same answer.
	if (status === 422) return "GitHub found the request invalid, so trying again won't help.";
	return "Try again in a moment.";
}
