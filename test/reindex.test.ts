import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { FakeAi } from "./helpers/fake-ai";
import type { FakeGitHub } from "./helpers/fake-github";
import { FakeVectorize } from "./helpers/fake-vectorize";
import { TEST_ADMIN_SECRET, TEST_MCP_TOKEN, TEST_WEBHOOK_SECRET, envWithIndex, fakeNotesRepo, fetchWorker, fetchWorkerWithBackground, mcpInitialize } from "./helpers/worker";

describe("POST /admin/reindex", () => {
	let github: FakeGitHub;
	let ai: FakeAi;
	let vectorize: FakeVectorize;
	let env: Env;

	beforeEach(() => {
		github = fakeNotesRepo();
		vi.spyOn(globalThis, "fetch").mockImplementation(github.fetch);
		ai = new FakeAi();
		vectorize = new FakeVectorize();
		env = envWithIndex(ai, vectorize);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	/**
	 * Calls the reindex the way scripts/reindex.mjs does, and waits for anything it left running.
	 * `authorization` is the Authorization header; null sends none. (Not undefined: passing undefined
	 * would get the default, the right token.)
	 */
	async function reindex(query = "", authorization: string | null = `Bearer ${TEST_ADMIN_SECRET}`, options: { method?: string; env?: Env } = {}): Promise<Response> {
		const headers = new Headers();
		if (authorization !== null) {
			headers.set("Authorization", authorization);
		}
		const { response, background } = await fetchWorkerWithBackground(`/admin/reindex${query}`, { method: options.method ?? "POST", headers }, options.env ?? env);
		await background;
		return response;
	}

	/** Adds `count` notes to the branch, named so the list GitHub gives is in the order they were added. */
	function addNotes(count: number): string[] {
		const paths = Array.from({ length: count }, (_, n) => `estudos/nota-${String(n + 1).padStart(2, "0")}.md`);
		for (const path of paths) {
			github.addFile(path, `# Nota\n\nTexto de ${path}.\n`);
		}
		return paths;
	}

	/** The notes with vectors in the index, in path order. */
	function indexedPaths(): string[] {
		return [...new Set([...vectorize.vectors.values()].map((vector) => String(vector.metadata?.path)))].sort();
	}

	describe("who gets in", () => {
		// The reindex reads every note and writes the index, so without the right token it must look
		// like a route that doesn't exist (NFR1), like /mcp. Each secret opens only its own route.
		it.each([
			["no Authorization header", null],
			["a wrong token of the same length", `Bearer ${"f".repeat(48)}`],
			["a token of another length", "Bearer 0123456789abcdef"],
			["the token without the Bearer scheme", TEST_ADMIN_SECRET],
			["the MCP token", `Bearer ${TEST_MCP_TOKEN}`],
			["the webhook secret", `Bearer ${TEST_WEBHOOK_SECRET}`],
		])("answers %s exactly like a route that doesn't exist", async (_case, authorization) => {
			addNotes(1);
			const unknown = await fetchWorker("/no-such-route", { method: "POST" });

			const response = await reindex("", authorization);

			expect(response.status).toBe(404);
			expect([...response.headers]).toEqual([...unknown.headers]);
			expect(await response.text()).toBe(await unknown.text());
			expect(github.requests).toHaveLength(0);
			expect(vectorize.calls).toHaveLength(0);
		});

		it("answers a GET with the right token exactly like a route that doesn't exist", async () => {
			addNotes(1);
			const unknown = await fetchWorker("/no-such-route", { method: "POST" });

			const response = await reindex("", `Bearer ${TEST_ADMIN_SECRET}`, { method: "GET" });

			expect(response.status).toBe(404);
			expect(await response.text()).toBe(await unknown.text());
			expect(github.requests).toHaveLength(0);
		});

		// Before `wrangler secret put ADMIN_SECRET`, the deployed Worker must not reindex for anyone.
		it.each([
			["unset", undefined],
			["empty", ""],
		])("answers 404 to every request while ADMIN_SECRET is %s", async (_case, secret) => {
			addNotes(1);
			const withoutSecret = envWithIndex(ai, vectorize, { ADMIN_SECRET: secret });

			// "Bearer" alone covers "Bearer " too: the platform trims a header value's trailing spaces.
			for (const authorization of [null, "Bearer", "Bearer undefined", `Bearer ${TEST_ADMIN_SECRET}`]) {
				const response = await reindex("", authorization, { env: withoutSecret });
				expect(response.status, String(authorization)).toBe(404);
			}
			expect(github.requests).toHaveLength(0);
		});

		it("doesn't open /mcp with the admin token", async () => {
			const response = await fetchWorker("/mcp", mcpInitialize(`Bearer ${TEST_ADMIN_SECRET}`));

			expect(response.status).toBe(404);
		});

		// A test can't measure timing reliably, so this checks that the token goes through the
		// platform's constant-time comparison, for a wrong token of the same length and of another.
		it("compares the token in constant time", async () => {
			const timingSafeEqual = vi.spyOn(crypto.subtle, "timingSafeEqual");

			for (const token of ["f".repeat(48), "0123456789abcdef"]) {
				timingSafeEqual.mockClear();

				const response = await reindex("", `Bearer ${token}`);

				expect(response.status).toBe(404);
				expect(timingSafeEqual, token).toHaveBeenCalledOnce();
			}
		});
	});

	describe("pages", () => {
		it("indexes 10 notes a page, in the order of the list, until next_cursor is null", async () => {
			const paths = addNotes(23);

			const first = await reindex();
			expect(first.status).toBe(200);
			expect(await first.json()).toEqual({ indexed: 10, failed: [], next_cursor: 10 });
			expect(indexedPaths()).toEqual(paths.slice(0, 10));

			const second = await reindex("?cursor=10");
			expect(await second.json()).toEqual({ indexed: 10, failed: [], next_cursor: 20 });
			expect(indexedPaths()).toEqual(paths.slice(0, 20));

			const last = await reindex("?cursor=20");
			expect(await last.json()).toEqual({ indexed: 3, failed: [], next_cursor: null });
			expect(indexedPaths()).toEqual(paths);
		});

		// Workers Free allows 50 subrequests per request, and we assume calls to Workers AI and Vectorize
		// count (spec §5.2): one to list the notes, and up to 4 per note (spec §5.3).
		it("lists the notes once a page, and stays within 50 subrequests", async () => {
			addNotes(15);

			await reindex();

			const lists = github.requests.filter((request) => new URL(request.url).pathname.includes("/git/trees/"));
			expect(lists).toHaveLength(1);
			expect(github.requests.length + ai.calls.length + vectorize.calls.length).toBeLessThanOrEqual(50);
		});

		it("answers an empty last page past the end of the list", async () => {
			addNotes(3);

			const response = await reindex("?cursor=10");

			expect(await response.json()).toEqual({ indexed: 0, failed: [], next_cursor: null });
			expect(vectorize.calls).toHaveLength(0);
		});

		it("answers an empty last page for a repo with no notes", async () => {
			const response = await reindex();

			expect(await response.json()).toEqual({ indexed: 0, failed: [], next_cursor: null });
		});

		it("counts and indexes only notes", async () => {
			github.addFile(".obsidian/workspace.json", "{}");
			github.addFile("ideias/a.md", "# A\n\nTexto A.\n");
			github.addFile("imagens/foto.png", "png");

			const response = await reindex();

			expect(await response.json()).toEqual({ indexed: 1, failed: [], next_cursor: null });
			expect(indexedPaths()).toEqual(["ideias/a.md"]);
		});

		it.each(["-1", "abc", "1.5", "", "1e3", "+1", " 1", "0x10", "99999999999999999999"])("answers 400 to the cursor %j, and indexes nothing", async (cursor) => {
			addNotes(3);

			const response = await reindex(`?cursor=${encodeURIComponent(cursor)}`);

			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "The cursor must be a whole number, 0 or more." });
			expect(github.requests).toHaveLength(0);
		});
	});

	describe("failures", () => {
		it("lists the notes that failed, and indexes the others", async () => {
			vi.spyOn(console, "error").mockImplementation(() => {});
			github.addFile("ideias/a.md", "# A\n\nTexto A.\n");
			github.addFile("ideias/b.md", "# B\n\nEste falha.\n");
			github.addFile("ideias/c.md", "# C\n\nTexto C.\n");
			ai.failWhen = (text) => text.includes("falha");

			const response = await reindex();

			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ indexed: 2, failed: ["ideias/b.md"], next_cursor: null });
			expect(indexedPaths()).toEqual(["ideias/a.md", "ideias/c.md"]);
		});

		it.each([
			["GitHub answers with an error", () => (github.failWith = 503), "Couldn't list the notes: GitHub answered 503."],
			["GitHub can't be reached", () => (github.networkDown = true), "Couldn't list the notes: GitHub didn't answer."],
		])("answers 500 when %s while it lists the notes", async (_case, breakIt, error) => {
			addNotes(3);
			breakIt();

			const response = await reindex();

			expect(response.status).toBe(500);
			expect(await response.json()).toEqual({ error });
			expect(vectorize.calls).toHaveLength(0);
		});

		it("answers 500 while GITHUB_TOKEN is unset", async () => {
			addNotes(3);

			const response = await reindex("", `Bearer ${TEST_ADMIN_SECRET}`, { env: envWithIndex(ai, vectorize, { GITHUB_TOKEN: undefined }) });

			expect(response.status).toBe(500);
			expect(await response.json()).toEqual({ error: "The GITHUB_TOKEN secret isn't set. Set it with `npx wrangler secret put GITHUB_TOKEN`." });
			expect(github.requests).toHaveLength(0);
		});
	});
});
