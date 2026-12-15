/**
 * An in-memory stand-in for the part of GitHub's REST API the Worker calls. Tests put its `fetch`
 * in place of the global one, so the Worker talks to it instead of the network.
 *
 * It behaves like the real API where the Worker depends on it: a request without the right token
 * gets 401, one without a User-Agent gets 403, a repo with no commits yet gets 409, and a tree read
 * without `recursive` lists only the top level. A file is read at the branch named by `ref` (the
 * default branch without it, which this fake leaves empty), and its path is URL-decoded once, as
 * GitHub does. A folder is read as what's directly in it, as GitHub answers. Anything that isn't
 * api.github.com throws, so a test fails if the Worker tries to reach another host.
 */
export class FakeGitHub {
	/** Every request the Worker sent, in order. */
	readonly requests: Request[] = [];
	/** The status of every answer, in order, so a test can check which case it exercised. */
	readonly statuses: number[] = [];
	/** When set, every request gets this status, as during an outage or with a revoked token. */
	failWith: number | undefined;
	/** When set, every write (PUT or DELETE) gets this status, and reads still work. */
	failWritesWith: number | undefined;
	/** When true, `fetch` throws as it does when the network fails: no response at all. */
	networkDown = false;
	/**
	 * Runs as each write arrives, before GitHub checks it. A test uses it to play another agent that
	 * commits at that very moment, so the Worker's write meets a newer version than the one it read.
	 */
	beforeWrite: (() => void) | undefined;
	/** Every commit the Worker's writes made, in order. */
	readonly commits: { message: string; path: string; sha: string }[] = [];
	/** Files on the branch, path to content and blob sha, in the order they were added. */
	private readonly files = new Map<string, { content: string; sha: string }>();
	/** A new repo has no commits until the first file is added. */
	private hasCommits = false;
	/** Counts the versions of files, to give each one its own sha. */
	private versions = 0;

	constructor(private readonly repo: { name: string; branch: string; token: string }) {}

	/** Commits a file to the branch, or a new version of it. */
	addFile(path: string, content = "# Nota\n"): void {
		this.versions += 1;
		this.files.set(path, { content, sha: blobSha(this.versions) });
		this.hasCommits = true;
	}

	/** Deletes a file from the branch, as a push from somewhere else would. */
	removeFile(path: string): void {
		this.files.delete(path);
	}

	/** A file's content on the branch, or undefined when there's no such file. */
	file(path: string): string | undefined {
		return this.files.get(path)?.content;
	}

	readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const request = new Request(input, init);
		this.requests.push(request);
		const response = await this.answer(request);
		this.statuses.push(response.status);
		return response;
	};

	private async answer(request: Request): Promise<Response> {
		const url = new URL(request.url);

		if (url.origin !== "https://api.github.com") {
			throw new Error(`The Worker tried to reach ${url.origin}, and tests never reach the network`);
		}
		if (this.networkDown) {
			throw new TypeError("Network connection lost.");
		}
		if (request.headers.get("Authorization") !== `Bearer ${this.repo.token}`) {
			return errorResponse(401, "Bad credentials");
		}
		if (!request.headers.get("User-Agent")) {
			return errorResponse(403, "Request forbidden by administrative rules. Please make sure your request has a User-Agent header");
		}
		if (this.failWith !== undefined) {
			return errorResponse(this.failWith, "Simulated failure");
		}
		if (this.failWritesWith !== undefined && (request.method === "PUT" || request.method === "DELETE")) {
			return errorResponse(this.failWritesWith, "Simulated failure");
		}
		if (request.method === "GET" && url.pathname === `/repos/${this.repo.name}/git/trees/${this.repo.branch}`) {
			// Before its first commit a repo has no tree at all, and GitHub answers 409.
			if (!this.hasCommits) {
				return errorResponse(409, "Git Repository is empty.");
			}
			// GitHub treats any value of `recursive` as "yes", even 0 or false.
			return Response.json(this.tree(url.searchParams.has("recursive")));
		}
		const contentsPrefix = `/repos/${this.repo.name}/contents/`;
		if (url.pathname.startsWith(contentsPrefix)) {
			const path = decodePath(url.pathname.slice(contentsPrefix.length));
			if (path === undefined) {
				return errorResponse(400, "Problems parsing the path");
			}
			if (request.method === "GET") {
				return this.readContents(path, url, request);
			}
			if (request.method === "PUT") {
				return this.writeContents(path, url, (await request.json()) as WriteBody);
			}
			if (request.method === "DELETE") {
				return this.deleteContents(path, (await request.json()) as WriteBody);
			}
		}
		return errorResponse(404, "Not Found");
	}

	/**
	 * PUT /repos/{owner}/{repo}/contents/{path}: creates a file, or replaces the version whose sha the
	 * request names. Like GitHub, it refuses to create a file that's already there (422) and to replace
	 * a version that's no longer the current one (409), so nothing gets overwritten by accident.
	 */
	private writeContents(path: string, url: URL, body: WriteBody): Response {
		const branch = body.branch ?? DEFAULT_BRANCH;
		if (branch !== this.repo.branch) {
			return errorResponse(404, `Branch ${branch} not found`);
		}
		if (!body.message || typeof body.content !== "string") {
			return errorResponse(422, 'Invalid request.\n\n"message" and "content" are required.');
		}
		this.beforeWrite?.();
		const current = this.files.get(path);
		if (current && body.sha === undefined) {
			return errorResponse(422, 'Invalid request.\n\n"sha" wasn\'t supplied.');
		}
		if (body.sha !== undefined && body.sha !== current?.sha) {
			return errorResponse(409, `${path} does not match ${body.sha}`);
		}
		this.addFile(path, utf8FromBase64(body.content));
		const commit = this.commit(body.message, path);
		const file = this.files.get(path);
		return Response.json(
			{
				content: { type: "file", name: path.split("/").at(-1), path, sha: file?.sha, url: url.href },
				commit: { sha: commit, message: body.message },
			},
			{ status: current ? 200 : 201 },
		);
	}

	/**
	 * DELETE /repos/{owner}/{repo}/contents/{path}: deletes the version whose sha the request names.
	 * Like GitHub, it answers 404 when there's no such file, and 409 when that version isn't the
	 * current one any more.
	 */
	private deleteContents(path: string, body: WriteBody): Response {
		const branch = body.branch ?? DEFAULT_BRANCH;
		if (branch !== this.repo.branch) {
			return errorResponse(404, `Branch ${branch} not found`);
		}
		if (!body.message || body.sha === undefined) {
			return errorResponse(422, 'Invalid request.\n\n"message" and "sha" are required.');
		}
		this.beforeWrite?.();
		const current = this.files.get(path);
		if (!current) {
			return errorResponse(404, "Not Found");
		}
		if (body.sha !== current.sha) {
			return errorResponse(409, `${path} does not match ${body.sha}`);
		}
		this.files.delete(path);
		return Response.json({ content: null, commit: { sha: this.commit(body.message, path), message: body.message } });
	}

	/** Records a commit and gives it a sha. */
	private commit(message: string, path: string): string {
		const sha = commitSha(this.commits.length + 1);
		this.commits.push({ message, path, sha });
		return sha;
	}

	/** GET /repos/{owner}/{repo}/contents/{path}, for a file or a folder. */
	private readContents(path: string, url: URL, request: Request): Response {
		const ref = url.searchParams.get("ref") ?? DEFAULT_BRANCH;
		if (ref !== this.repo.branch) {
			return errorResponse(404, `No commit found for the ref ${ref}`);
		}
		const file = this.files.get(path);
		if (!file) {
			return this.readFolder(path, request) ?? errorResponse(404, "Not Found");
		}
		const bytes = new TextEncoder().encode(file.content);
		const tooBig = bytes.byteLength > ONE_MB;
		// Between 1 and 100 MB, GitHub's docs support only the raw and "object" media types. With the
		// object one, it sends no content and says so with encoding "none"; the default one refuses.
		if (tooBig && !request.headers.get("Accept")?.includes("application/vnd.github.object")) {
			return Response.json(
				{
					message: "This API returns blobs up to 1 MB in size. The requested blob is too large to fetch via the API.",
					errors: [{ resource: "Blob", field: "data", code: "too_large" }],
					documentation_url: "https://docs.github.com/rest/repos/contents",
					status: "403",
				},
				{ status: 403 },
			);
		}
		const htmlUrl = `https://github.com/${this.repo.name}/blob/${this.repo.branch}/${url.pathname.slice(`/repos/${this.repo.name}/contents/`.length)}`;
		return Response.json({
			type: "file",
			encoding: tooBig ? "none" : "base64",
			size: bytes.byteLength,
			name: path.split("/").at(-1),
			path,
			content: tooBig ? "" : base64Lines(bytes),
			sha: file.sha,
			url: url.href,
			git_url: `https://api.github.com/repos/${this.repo.name}/git/blobs/${file.sha}`,
			html_url: htmlUrl,
			download_url: `https://raw.githubusercontent.com/${this.repo.name}/${this.repo.branch}/${path}`,
			_links: { self: url.href, git: `https://api.github.com/repos/${this.repo.name}/git/blobs/${file.sha}`, html: htmlUrl },
		});
	}

	/**
	 * A folder's contents: what's directly in it, or undefined when no file is under that path. As
	 * GitHub documents it, the default media type answers with the list, and the "object" one with an
	 * object of type "dir" that holds it in `entries`.
	 */
	private readFolder(path: string, request: Request): Response | undefined {
		const children = new Map<string, "file" | "dir">();
		for (const filePath of this.files.keys()) {
			if (filePath.startsWith(`${path}/`)) {
				const [name = "", ...deeper] = filePath.slice(path.length + 1).split("/");
				children.set(name, deeper.length > 0 ? "dir" : "file");
			}
		}
		if (children.size === 0) {
			return undefined;
		}
		const entries = [...children].map(([name, type]) => ({ type, name, path: `${path}/${name}` }));
		if (request.headers.get("Accept")?.includes("application/vnd.github.object")) {
			return Response.json({ type: "dir", name: path.split("/").at(-1), path, sha: treeSha(path.length), entries });
		}
		return Response.json(entries);
	}

	/** The body of GET /repos/{owner}/{repo}/git/trees/{branch}, as GitHub documents it. */
	private tree(recursive: boolean) {
		const entries: TreeEntry[] = [];
		const folders = new Set<string>();
		for (const [path, file] of this.files) {
			// A recursive tree lists each folder ("tree") before the files in it ("blob").
			const parts = path.split("/");
			for (let depth = 1; depth < parts.length; depth++) {
				const folder = parts.slice(0, depth).join("/");
				if (!folders.has(folder)) {
					folders.add(folder);
					entries.push(this.entry(folder, "tree", treeSha(folder.length)));
				}
			}
			entries.push(this.entry(path, "blob", file.sha, new TextEncoder().encode(file.content).byteLength));
		}
		return {
			sha: treeSha(0),
			url: `https://api.github.com/repos/${this.repo.name}/git/trees/${treeSha(0)}`,
			// Without `recursive`, GitHub lists only the entries at the top of the tree.
			tree: recursive ? entries : entries.filter((entry) => !entry.path.includes("/")),
			truncated: false,
		};
	}

	private entry(path: string, type: "blob" | "tree", sha: string, size?: number): TreeEntry {
		const kind = type === "blob" ? "blobs" : "trees";
		return {
			path,
			mode: type === "blob" ? "100644" : "040000",
			type,
			sha,
			...(size === undefined ? {} : { size }),
			url: `https://api.github.com/repos/${this.repo.name}/git/${kind}/${sha}`,
		};
	}
}

/** The body of a write: PUT (message, content, branch, and sha to replace a file) or DELETE (message, sha, branch). */
interface WriteBody {
	message?: string;
	content?: string;
	sha?: string;
	branch?: string;
}

interface TreeEntry {
	path: string;
	mode: string;
	type: "blob" | "tree";
	sha: string;
	size?: number;
	url: string;
}

/** The branch GitHub reads when a request names none. The fake keeps it empty. */
const DEFAULT_BRANCH = "main";

/** Past this size, GitHub's contents API won't send a file's content inline. */
const ONE_MB = 1024 * 1024;

/** A path from the URL, each segment decoded once; undefined when a "%" escape is malformed. */
function decodePath(raw: string): string | undefined {
	try {
		return raw.split("/").map(decodeURIComponent).join("/");
	} catch {
		return undefined;
	}
}

/** Base64 of the bytes, broken into lines of 60 characters, as GitHub sends file contents. */
function base64Lines(bytes: Uint8Array): string {
	const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
	return base64.match(/.{1,60}/g)?.join("\n") ?? "";
}

/**
 * The text in a base64 content the Worker sent. Stricter than GitHub, which stores any bytes: the
 * notes are UTF-8 text, so anything else means the Worker encoded the text wrong, and the test fails.
 * A byte order mark stays the text's first character, as GitHub keeps every byte, so a test sees it.
 */
function utf8FromBase64(base64: string): string {
	const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		throw new Error("The Worker sent a file content that isn't UTF-8 text in base64");
	}
}

/** 40 hex characters shaped like a Git SHA, different in the first 7 for each version. */
function blobSha(version: number): string {
	return `${version.toString(16).padStart(7, "0")}${"b".repeat(33)}`;
}

/** A commit's sha: 7 hex digits that count the commits, so the first one is "0000001…". */
function commitSha(count: number): string {
	return `${count.toString(16).padStart(7, "0")}${"c".repeat(33)}`;
}

function treeSha(seed: number): string {
	return seed.toString(16).padStart(40, "0");
}

/** GitHub's error body: a message and a link to the docs. */
function errorResponse(status: number, message: string): Response {
	return Response.json({ message, documentation_url: "https://docs.github.com/rest", status: String(status) }, { status });
}
