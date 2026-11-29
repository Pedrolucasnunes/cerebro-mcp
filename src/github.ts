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
 * Creates `path` with `content` on the branch, in one commit with `message`, and gives the commit's
 * sha; undefined when a file is already there, which is left as it was. GitHub refuses to create an
 * existing file with 422, but it uses 422 for other problems too, so a 422 only counts as "already
 * there" when the file is.
 */
export async function createFile(notes: NotesRepo, path: string, content: string, message: string): Promise<string | undefined> {
	try {
		return await putFile(notes, path, content, message);
	} catch (error) {
		if (error instanceof GitHubError && error.status === 422 && (await readFile(notes, path)) !== undefined) {
			return undefined;
		}
		throw error;
	}
}

/**
 * Replaces the version `sha` of `path` with `content`, in one commit with `message`, and gives the
 * commit's sha. GitHub refuses with 409 when the file changed after that version was read, so a
 * change in between is never overwritten. Writes at the same moment can fail too, usually with 409:
 * GitHub's docs say to "use these endpoints serially".
 */
export function replaceFile(notes: NotesRepo, path: string, content: string, message: string, sha: string): Promise<string> {
	return putFile(notes, path, content, message, sha);
}

/** PUT /repos/{owner}/{repo}/contents/{path}: one commit. A sha makes it a replace, none a create. */
async function putFile(notes: NotesRepo, path: string, content: string, message: string, sha?: string): Promise<string> {
	const response = await fetch(contentsUrl(notes, path), {
		method: "PUT",
		headers: headers(notes.token),
		body: JSON.stringify({ message, content: toBase64(content), branch: notes.branch, ...(sha === undefined ? {} : { sha }) }),
	});
	if (!response.ok) {
		throw new GitHubError(response.status);
	}
	const body = (await response.json()) as { commit: { sha: string } };
	return body.commit.sha;
}

/**
 * Deletes the version `sha` of `path`, in one commit with `message`, and gives the commit's sha.
 * GitHub refuses with 409 when the file changed after that version was read, and with 404 when it's
 * already gone. The file stays in the Git history.
 */
export async function deleteFile(notes: NotesRepo, path: string, message: string, sha: string): Promise<string> {
	const response = await fetch(contentsUrl(notes, path), {
		method: "DELETE",
		headers: headers(notes.token),
		body: JSON.stringify({ message, sha, branch: notes.branch }),
	});
	if (!response.ok) {
		throw new GitHubError(response.status);
	}
	const body = (await response.json()) as { commit: { sha: string } };
	return body.commit.sha;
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

/**
 * The text in a base64 file content. GitHub breaks the base64 into lines, and `fromBase64` skips
 * those. Both helpers use the runtime's own base64 functions: a loop in JavaScript over every byte
 * took about 10 ms of CPU for a 100 KB note, the free plan's whole budget for a request (NFR6).
 */
function fromBase64(base64: string): string {
	// ignoreBOM: true keeps a byte order mark as the text's first character, so an edit writes it
	// back. fatal: false turns bytes that aren't UTF-8 into "�" instead of failing (spec §10).
	return new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(Uint8Array.fromBase64(base64));
}

/** Base64 of the text's UTF-8 bytes, the way the contents API takes a file. */
function toBase64(text: string): string {
	return new TextEncoder().encode(text).toBase64();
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
