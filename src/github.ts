/**
 * Calls to GitHub's REST API. The notes repo is the source of truth (ADR 002), so tools read it
 * here, when they run, and keep nothing between requests.
 */

/** Where the notes live, and the token that can read them. */
export interface NotesRepo {
	/** "owner/name", from NOTES_REPO in wrangler.jsonc. */
	repo: string;
	/** From NOTES_BRANCH in wrangler.jsonc. */
	branch: string;
	/** The GITHUB_TOKEN secret. */
	token: string;
}

/** GitHub answered with an error status. The message names the status, never the token. */
export class GitHubError extends Error {
	constructor(readonly status: number) {
		super(`GitHub answered ${status}`);
	}
}

/**
 * The path of every file on the branch, in one call: the branch's tree, read recursively.
 * A repo with no commits yet gives an empty list. Past 100,000 entries or 7 MB GitHub cuts the
 * list short, and this reads what it got (spec §10).
 */
export async function listFiles(notes: NotesRepo): Promise<string[]> {
	const url = `https://api.github.com/repos/${notes.repo}/git/trees/${encodeURIComponent(notes.branch)}?recursive=1`;
	const response = await fetch(url, { headers: headers(notes.token) });
	// Before its first commit a repo has no tree, and GitHub answers 409 ("Git Repository is empty").
	// Every 409 here is taken to mean that: for the notes, the same as a repo with no files.
	if (response.status === 409) {
		return [];
	}
	if (!response.ok) {
		throw new GitHubError(response.status);
	}
	const body = (await response.json()) as { tree: { path: string; type: string }[] };
	// A "blob" is a file; a "tree" is a folder.
	return body.tree.filter((entry) => entry.type === "blob").map((entry) => entry.path);
}

/** A file read from the branch: the sha of this version, and its text. */
export interface RepoFile {
	sha: string;
	/** Undefined for a file over 1 MB: GitHub's contents API doesn't send those inline. */
	content: string | undefined;
}

/** Reads the file at `path` on the branch, with its sha. Undefined when there's no file there (404). */
export async function readFile(notes: NotesRepo, path: string): Promise<RepoFile | undefined> {
	const url = `${contentsUrl(notes, path)}?ref=${encodeURIComponent(notes.branch)}`;
	// With the "object" media type, GitHub answers a file between 1 and 100 MB with no content and
	// encoding "none", as its docs say. The default media type doesn't support those files at all.
	const response = await fetch(url, { headers: headers(notes.token, "application/vnd.github.object") });
	if (response.status === 404) {
		return undefined;
	}
	if (!response.ok) {
		throw new GitHubError(response.status);
	}
	const body = (await response.json()) as { type: string; encoding: string; content: string; sha: string };
	// A folder or a symlink at that path isn't a file to read.
	if (body.type !== "file") {
		return undefined;
	}
	return { sha: body.sha, content: body.encoding === "base64" ? fromBase64(body.content) : undefined };
}

/**
 * The contents API URL for `path`. Each segment is URL-encoded (spec §3), so the characters Git
 * allows in a name stay part of it: "?" and "#" don't end the path, "%" doesn't start an escape,
 * and a backslash doesn't read as a "/".
 */
function contentsUrl(notes: NotesRepo, path: string): string {
	const encodedPath = path.split("/").map(encodeURIComponent).join("/");
	return `https://api.github.com/repos/${notes.repo}/contents/${encodedPath}`;
}

/** The text in a base64 file content. GitHub breaks the base64 into lines, and `atob` skips those. */
function fromBase64(base64: string): string {
	// atob gives one character per byte; TextDecoder turns the bytes back into UTF-8 text.
	const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
	return new TextDecoder().decode(bytes);
}

function headers(token: string, accept = "application/vnd.github+json"): HeadersInit {
	return {
		Authorization: `Bearer ${token}`,
		Accept: accept,
		// Pinned, so a newer API version can't change the answers without a code change.
		"X-GitHub-Api-Version": "2026-03-10",
		// GitHub rejects requests without a User-Agent.
		"User-Agent": "cerebro-mcp",
	};
}
