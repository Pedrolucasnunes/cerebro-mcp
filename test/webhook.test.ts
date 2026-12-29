import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { vectorIds } from "../src/indexer";
import type { PushCommit } from "../src/push";
import { FakeAi, embeddingOf } from "./helpers/fake-ai";
import type { FakeGitHub } from "./helpers/fake-github";
import { FakeVectorize } from "./helpers/fake-vectorize";
import { type Delivery, delivery, pingPayload, pushPayload } from "./helpers/webhook";
import { TEST_ADMIN_SECRET, TEST_GITHUB_TOKEN, TEST_MCP_TOKEN, TEST_WEBHOOK_SECRET, envWithIndex, fakeNotesRepo, fetchWorker, fetchWorkerWithBackground, mcpInitialize } from "./helpers/worker";

/** A decision log as record_decision writes it: a # title with no text of its own, then one ## per decision. */
const LOG_PATH = "decisoes/aprovaoab-mcp.md";
const LOG_TEXT = [
	"# Decisões: aprovaoab-mcp",
	"",
	"## 2026-11-25: v1 sem login",
	"",
	"As provas e os gabaritos são públicos na FGV; o que é pago é o diagnóstico.",
	"",
	"## 2026-11-26: Workers Free",
	"",
	"O plano grátis basta para um usuário.",
	"",
].join("\n");

/** The text embedded for each of LOG_TEXT's two decisions: the note's title and the heading, then the text. */
const LOG_EMBEDDED = [
	"Decisões: aprovaoab-mcp > 2026-11-25: v1 sem login\n\nAs provas e os gabaritos são públicos na FGV; o que é pago é o diagnóstico.",
	"Decisões: aprovaoab-mcp > 2026-11-26: Workers Free\n\nO plano grátis basta para um usuário.",
];

describe("POST /github-webhook", () => {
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

	/** Sends a delivery to the webhook, and waits for the indexing it started, if any. */
	async function deliver(request: Delivery | RequestInit, withEnv: Env = env): Promise<Response> {
		const { response, background } = await fetchWorkerWithBackground("/github-webhook", request, withEnv);
		await background;
		return response;
	}

	/** Delivers a push of `commits` to the notes branch, and waits for its indexing. */
	async function push(...commits: Partial<PushCommit>[]): Promise<Response> {
		return deliver(await delivery("push", pushPayload(commits)));
	}

	/** The webhook read nothing on GitHub, embedded nothing and changed nothing in the index. */
	function expectNothingIndexed(): void {
		expect(github.requests).toHaveLength(0);
		expect(ai.calls).toHaveLength(0);
		expect(vectorize.calls).toHaveLength(0);
	}

	/** Puts `count` vectors of `path` in the index, as an earlier version of the note left them. */
	async function indexEarlierVersion(path: string, count: number): Promise<void> {
		const ids = await vectorIds(path);
		for (const [seq, id] of ids.slice(0, count).entries()) {
			vectorize.vectors.set(id, { id, values: embeddingOf(`antiga ${seq}`), metadata: { path, seq, heading: "Antiga", text: `Versão antiga ${seq}.` } });
		}
	}

	describe("who gets in", () => {
		// Before `wrangler secret put WEBHOOK_SECRET`, the route must look like it doesn't exist, as /mcp
		// does without MCP_TOKEN. An empty secret counts as unset: it's no secret at all.
		it.each([
			["unset", undefined],
			["empty", ""],
		])("answers every delivery exactly like a route that doesn't exist while WEBHOOK_SECRET is %s", async (_case, secret) => {
			github.addFile(LOG_PATH, LOG_TEXT);
			const withoutSecret = envWithIndex(ai, vectorize, { WEBHOOK_SECRET: secret });
			const unknown = await fetchWorker("/no-such-route", { method: "POST" });
			const unknownHeaders = [...unknown.headers];
			// A response's body can be read only once, so it's read here, before the loop.
			const unknownText = await unknown.text();
			const signed = await delivery("push", pushPayload([{ modified: [LOG_PATH] }]));
			const unsigned = await delivery("push", pushPayload([{ modified: [LOG_PATH] }]));
			unsigned.headers.delete("X-Hub-Signature-256");

			for (const [name, request] of [["signed", signed], ["unsigned", unsigned]] as const) {
				const response = await deliver(request, withoutSecret);

				expect(response.status, name).toBe(404);
				expect([...response.headers]).toEqual(unknownHeaders);
				expect(await response.text()).toBe(unknownText);
			}
			expectNothingIndexed();
		});

		it.each(["GET", "PUT"])("answers a %s exactly like a route that doesn't exist", async (method) => {
			github.addFile(LOG_PATH, LOG_TEXT);
			const signed = await delivery("push", pushPayload([{ modified: [LOG_PATH] }]));
			const unknown = await fetchWorker("/no-such-route", { method: "POST" });

			// A GET can't have a body.
			const response = await deliver({ method, headers: signed.headers, body: method === "GET" ? undefined : signed.body });

			expect(response.status).toBe(404);
			expect([...response.headers]).toEqual([...unknown.headers]);
			expect(await response.text()).toBe(await unknown.text());
			expectNothingIndexed();
		});

		// Only someone with the secret can sign a body, so only GitHub can trigger indexing (spec §7).
		it.each([
			["no signature", (signed: Delivery) => signed.headers.delete("X-Hub-Signature-256")],
			["an empty signature", (signed: Delivery) => signed.headers.set("X-Hub-Signature-256", "")],
			["the signature without its sha256= prefix", (signed: Delivery) => signed.headers.set("X-Hub-Signature-256", signed.headers.get("X-Hub-Signature-256")?.slice("sha256=".length) ?? "")],
			["a body changed after it was signed", (signed: Delivery) => (signed.body = signed.body.replace(LOG_PATH, "ideias/outra.md"))],
		])("answers 401 to a push with %s, and indexes nothing", async (_case, tamper) => {
			github.addFile(LOG_PATH, LOG_TEXT);
			github.addFile("ideias/outra.md", "# Outra\n\nTexto.\n");
			const signed = await delivery("push", pushPayload([{ modified: [LOG_PATH] }]));
			tamper(signed);

			const response = await deliver(signed);

			expect(response.status).toBe(401);
			expectNothingIndexed();
		});

		it.each([
			["another secret", "outro-segredo"],
			["the MCP token", TEST_MCP_TOKEN],
			["the admin token", TEST_ADMIN_SECRET],
		])("answers 401 to a push signed with %s, and indexes nothing", async (_case, secret) => {
			github.addFile(LOG_PATH, LOG_TEXT);

			const response = await deliver(await delivery("push", pushPayload([{ modified: [LOG_PATH] }]), { secret }));

			expect(response.status).toBe(401);
			expectNothingIndexed();
		});

		// GitHub signs the bytes it sends. JSON parsed and written back would lose these spaces and line
		// breaks, and the signature would no longer match: the body is checked before it's parsed.
		it("checks the signature against the body exactly as GitHub sent it", async () => {
			github.addFile(LOG_PATH, LOG_TEXT);
			const indented = JSON.stringify(pushPayload([{ modified: [LOG_PATH] }]), null, 2);

			const response = await deliver(await delivery("push", indented));

			expect(response.status).toBe(202);
			expect(vectorize.vectorsOf(LOG_PATH)).toHaveLength(2);
		});

		it("doesn't open /mcp with the webhook secret", async () => {
			const response = await fetchWorker("/mcp", mcpInitialize(`Bearer ${TEST_WEBHOOK_SECRET}`));

			expect(response.status).toBe(404);
		});

		// A test can't measure timing reliably, so this checks that the signature goes through the
		// platform's constant-time comparison.
		it("compares the signature in constant time", async () => {
			const timingSafeEqual = vi.spyOn(crypto.subtle, "timingSafeEqual");
			const signed = await delivery("push", pushPayload([{ modified: [LOG_PATH] }]));
			signed.headers.set("X-Hub-Signature-256", `sha256=${"0".repeat(64)}`);

			const response = await deliver(signed);

			expect(response.status).toBe(401);
			expect(timingSafeEqual).toHaveBeenCalledOnce();
		});
	});

	describe("which deliveries it indexes", () => {
		// GitHub sends a ping when the webhook is created; its "Recent Deliveries" shows the answer.
		it("answers a ping with 200, and indexes nothing", async () => {
			const response = await deliver(await delivery("ping", pingPayload()));

			expect(response.status).toBe(200);
			expectNothingIndexed();
		});

		it.each(["issues", "pull_request", "release"])("answers 202 to a %s event, and indexes nothing", async (event) => {
			const response = await deliver(await delivery(event, { action: "opened" }));

			expect(response.status).toBe(202);
			expectNothingIndexed();
		});

		// Only the full ref of NOTES_BRANCH counts: a tag with the branch's name isn't the branch.
		it.each([
			["another branch", "refs/heads/rascunhos"],
			["a tag", "refs/tags/v1"],
			["a tag with the notes branch's name", "refs/tags/test-branch"],
		])("answers 202 to a push to %s, and indexes nothing", async (_case, ref) => {
			github.addFile(LOG_PATH, LOG_TEXT);

			const response = await deliver(await delivery("push", pushPayload([{ modified: [LOG_PATH] }], ref)));

			expect(response.status).toBe(202);
			expectNothingIndexed();
		});

		it("answers 202 to a push that deletes the branch, and indexes nothing", async () => {
			const deletion = { ...pushPayload([]), deleted: true, after: "0".repeat(40) };

			const response = await deliver(await delivery("push", deletion));

			expect(response.status).toBe(202);
			expectNothingIndexed();
		});

		// A webhook created with the content type application/x-www-form-urlencoded sends the JSON
		// as a form field. The 400 shows up in GitHub's "Recent Deliveries", with what to fix.
		it.each([
			["a form, as a webhook with the wrong content type sends", `payload=${encodeURIComponent(JSON.stringify(pushPayload([{ modified: [LOG_PATH] }])))}`],
			["JSON that isn't an object", "[]"],
			["a push without commits", JSON.stringify({ ref: "refs/heads/test-branch" })],
			["a commit without its lists of paths", JSON.stringify({ ref: "refs/heads/test-branch", commits: [{ id: "a".repeat(40) }] })],
		])("answers 400 to a signed push whose body is %s, and indexes nothing", async (_case, body) => {
			github.addFile(LOG_PATH, LOG_TEXT);

			const response = await deliver(await delivery("push", body, { contentType: body.startsWith("payload=") ? "application/x-www-form-urlencoded" : "application/json" }));

			expect(response.status).toBe(400);
			expect(await response.text()).toContain("application/json");
			expectNothingIndexed();
		});

		it("answers 500 while GITHUB_TOKEN is unset, and indexes nothing", async () => {
			github.addFile(LOG_PATH, LOG_TEXT);

			const response = await deliver(await delivery("push", pushPayload([{ modified: [LOG_PATH] }])), envWithIndex(ai, vectorize, { GITHUB_TOKEN: undefined }));

			expect(response.status).toBe(500);
			expect(await response.text()).toContain("GITHUB_TOKEN");
			expectNothingIndexed();
		});
	});

	describe("indexing a push", () => {
		// GitHub waits at most 10 seconds for an answer, so the webhook answers first and indexes after
		// (spec §5.2). The paused Workers AI holds the indexing until the test lets it go.
		it("answers 202 before it indexes", async () => {
			github.addFile(LOG_PATH, LOG_TEXT);
			const release = ai.pause();

			const { response, background } = await fetchWorkerWithBackground("/github-webhook", await delivery("push", pushPayload([{ modified: [LOG_PATH] }])), env);

			expect(response.status).toBe(202);
			expect(await response.text()).toBe("Notes to index: 1.");
			expect(vectorize.vectors.size).toBe(0);
			release();
			await background;
			expect(vectorize.vectorsOf(LOG_PATH)).toHaveLength(2);
		});

		it("indexes each section of a pushed note, with one Workers AI call for the whole note", async () => {
			github.addFile(LOG_PATH, LOG_TEXT);

			await push({ modified: [LOG_PATH] });

			expect(ai.calls).toEqual([{ model: "@cf/baai/bge-m3", inputs: { text: LOG_EMBEDDED, truncate_inputs: true } }]);
			const ids = await vectorIds(LOG_PATH);
			expect(vectorize.vectorsOf(LOG_PATH)).toEqual([
				{
					id: ids[0],
					values: embeddingOf(LOG_EMBEDDED[0] ?? ""),
					metadata: { path: LOG_PATH, seq: 0, heading: "2026-11-25: v1 sem login", text: "As provas e os gabaritos são públicos na FGV; o que é pago é o diagnóstico." },
				},
				{
					id: ids[1],
					values: embeddingOf(LOG_EMBEDDED[1] ?? ""),
					metadata: { path: LOG_PATH, seq: 1, heading: "2026-11-26: Workers Free", text: "O plano grátis basta para um usuário." },
				},
			]);
		});

		it("reads each note on the notes branch", async () => {
			github.addFile(LOG_PATH, LOG_TEXT);

			await push({ modified: [LOG_PATH] });

			expect(github.requests).toHaveLength(1);
			const url = new URL(github.requests[0]?.url ?? "");
			expect(url.pathname).toBe("/repos/test-owner/test-notes/contents/decisoes/aprovaoab-mcp.md");
			expect(url.searchParams.get("ref")).toBe("test-branch");
		});

		it("deletes the vectors a longer version of the note left behind", async () => {
			await indexEarlierVersion(LOG_PATH, 5);
			github.addFile(LOG_PATH, LOG_TEXT);

			await push({ modified: [LOG_PATH] });

			const ids = await vectorIds(LOG_PATH);
			expect(vectorize.vectorsOf(LOG_PATH).map((vector) => vector.id)).toEqual(ids.slice(0, 2));
			// Every id past the note's last chunk, so it works whatever the length of the version before.
			expect(vectorize.calls).toContainEqual({ method: "deleteByIds", ids: ids.slice(2) });
		});

		it("deletes every vector of a pushed note that's no longer on the branch", async () => {
			await indexEarlierVersion(LOG_PATH, 3);

			await push({ removed: [LOG_PATH] });

			expect(vectorize.vectorsOf(LOG_PATH)).toEqual([]);
			expect(vectorize.calls).toEqual([{ method: "deleteByIds", ids: await vectorIds(LOG_PATH) }]);
			expect(ai.calls).toHaveLength(0);
		});

		it("deletes every vector of a note left with no text to search", async () => {
			await indexEarlierVersion(LOG_PATH, 2);
			github.addFile(LOG_PATH, "# Decisões: aprovaoab-mcp\n");

			await push({ modified: [LOG_PATH] });

			expect(vectorize.vectorsOf(LOG_PATH)).toEqual([]);
			expect(ai.calls).toHaveLength(0);
		});

		it("indexes only the notes a push touched, and skips its other files", async () => {
			github.addFile("ideias/a.md", "# A\n\nTexto A.\n");
			github.addFile(".obsidian/workspace.json", "{}");
			github.addFile("imagens/foto.png", "png");
			github.addFile("ideias/.rascunho.md", "# Rascunho\n\nTexto.\n");

			await push({ added: [".obsidian/workspace.json", "ideias/a.md", "imagens/foto.png", "ideias/.rascunho.md"] });

			expect(github.requests.map((request) => new URL(request.url).pathname)).toEqual(["/repos/test-owner/test-notes/contents/ideias/a.md"]);
			expect([...vectorize.vectors.values()].map((vector) => vector.metadata?.path)).toEqual(["ideias/a.md"]);
		});

		it("reads and indexes a note once, however many of the push's commits touched it", async () => {
			github.addFile(LOG_PATH, LOG_TEXT);

			await push({ added: [LOG_PATH] }, { modified: [LOG_PATH] }, { modified: [LOG_PATH] });

			expect(github.requests).toHaveLength(1);
			expect(ai.calls).toHaveLength(1);
		});

		it("keeps the first 1,000 characters of a longer passage in the metadata, and embeds all of it", async () => {
			const paragraph = "a".repeat(1500);
			github.addFile(LOG_PATH, `# Nota\n\n${paragraph}\n`);

			await push({ modified: [LOG_PATH] });

			expect(ai.calls[0]?.inputs.text).toEqual([`Nota > Nota\n\n${paragraph}`]);
			expect(vectorize.vectorsOf(LOG_PATH)[0]?.metadata?.text).toBe("a".repeat(1000));
		});

		// A character outside the BMP, like an emoji, takes two UTF-16 units: cutting between them
		// would leave half a character, which isn't valid text.
		it("doesn't cut a character in two at the 1,000th position", async () => {
			github.addFile(LOG_PATH, `# Nota\n\n${"a".repeat(999)}😀${"b".repeat(500)}\n`);

			await push({ modified: [LOG_PATH] });

			expect(vectorize.vectorsOf(LOG_PATH)[0]?.metadata?.text).toBe("a".repeat(999));
		});
	});

	// GitHub may deliver two pushes out of order, and "Redeliver" sends an old one again. Either way the
	// index must end with the note as it is now, so the webhook reads each note on the branch, never at
	// the push's commit (ADR 011).
	describe("a delivery that arrives late", () => {
		it("leaves the note's current text in the index", async () => {
			// Two pushes changed the note, the second one last: the branch has its text now.
			const older = await delivery("push", pushPayload([{ modified: [LOG_PATH] }]));
			const newer = await delivery("push", pushPayload([{ modified: [LOG_PATH] }]));
			github.addFile(LOG_PATH, "# Nota\n\nVersão 2.\n");

			await deliver(newer);
			await deliver(older);

			expect(vectorize.vectorsOf(LOG_PATH).map((vector) => vector.metadata?.text)).toEqual(["Versão 2."]);
		});

		it("doesn't bring back a note deleted since", async () => {
			// One push added the note and a later one deleted it, so it's no longer on the branch.
			const added = await delivery("push", pushPayload([{ added: [LOG_PATH] }]));
			const removed = await delivery("push", pushPayload([{ removed: [LOG_PATH] }]));

			await deliver(removed);
			await deliver(added);

			expect(vectorize.vectorsOf(LOG_PATH)).toEqual([]);
		});
	});

	describe("limits and failures", () => {
		// Workers Free allows 50 subrequests per request; we assume calls to Workers AI and Vectorize count,
		// and a note takes up to 4. So a push indexes at most 10 notes; the reindex does the rest (spec §5.2).
		it("indexes the first 10 notes of a push that touched more, and logs push_too_large with the count", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const paths = Array.from({ length: 12 }, (_, n) => `ideias/nota-${String(n + 1).padStart(2, "0")}.md`);
			for (const path of paths) {
				github.addFile(path, `# Nota\n\nTexto de ${path}.\n`);
			}

			const response = await push({ added: paths });

			expect(response.status).toBe(202);
			expect(await response.text()).toBe("Notes to index: 10 of 12. Run the reindex for the rest.");
			expect(new Set([...vectorize.vectors.values()].map((vector) => vector.metadata?.path))).toEqual(new Set(paths.slice(0, 10)));
			expect(warn.mock.calls).toEqual([[{ event: "push_too_large", count: 12 }]]);
			expect(github.requests.length + ai.calls.length + vectorize.calls.length).toBeLessThanOrEqual(50);
		});

		it("indexes the first 40 passages of a note with more, and logs note_too_long with its path", async () => {
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const sections = Array.from({ length: 41 }, (_, n) => `## S${n + 1}\n\nTexto ${n + 1}.`);
			github.addFile(LOG_PATH, `# Longa\n\n${sections.join("\n\n")}\n`);

			await push({ modified: [LOG_PATH] });

			expect(vectorize.vectorsOf(LOG_PATH).map((vector) => vector.metadata?.heading)).toEqual(Array.from({ length: 40 }, (_, n) => `S${n + 1}`));
			expect(warn.mock.calls).toEqual([[{ event: "note_too_long", path: LOG_PATH }]]);
		});

		it("keeps indexing the other notes when one fails, and logs index_failed with its path and step", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			github.addFile("ideias/a.md", "# A\n\nTexto A.\n");
			github.addFile("ideias/b.md", "# B\n\nEste falha.\n");
			github.addFile("ideias/c.md", "# C\n\nTexto C.\n");
			ai.failWhen = (text) => text.includes("falha");

			const response = await push({ modified: ["ideias/a.md", "ideias/b.md", "ideias/c.md"] });

			expect(response.status).toBe(202);
			expect(vectorize.vectorsOf("ideias/a.md")).toHaveLength(1);
			expect(vectorize.vectorsOf("ideias/b.md")).toHaveLength(0);
			expect(vectorize.vectorsOf("ideias/c.md")).toHaveLength(1);
			expect(error.mock.calls).toEqual([[{ event: "index_failed", path: "ideias/b.md", step: "embed" }]]);
		});

		// Nothing retries (spec §10): the log says which note and which step, and the fix is GitHub's
		// "Redeliver" or the reindex.
		it.each([
			["GitHub answers with an error", () => (github.failWith = 500), { step: "read", reason: "GitHub answered 500" }],
			["GitHub can't be reached", () => (github.networkDown = true), { step: "read" }],
			["Workers AI fails", () => (ai.failWhen = () => true), { step: "embed" }],
			["Vectorize fails to store the vectors", () => (vectorize.failOn = "upsert"), { step: "upsert" }],
			["Vectorize fails to delete the leftovers", () => (vectorize.failOn = "deleteByIds"), { step: "delete" }],
		])("logs index_failed with the step when %s", async (_case, breakIt, logged) => {
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			github.addFile(LOG_PATH, LOG_TEXT);
			breakIt();

			const response = await push({ modified: [LOG_PATH] });

			expect(response.status).toBe(202);
			expect(error.mock.calls).toEqual([[{ event: "index_failed", path: LOG_PATH, ...logged }]]);
		});

		// GitHub's contents API doesn't send the text of a file over 1 MB (spec §10).
		it("logs index_failed for a note over 1 MB, and leaves its vectors as they were", async () => {
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			await indexEarlierVersion(LOG_PATH, 2);
			github.addFile(LOG_PATH, `# Grande\n\n${"a".repeat(1024 * 1024)}\n`);

			await push({ modified: [LOG_PATH] });

			expect(vectorize.vectorsOf(LOG_PATH).map((vector) => vector.metadata?.text)).toEqual(["Versão antiga 0.", "Versão antiga 1."]);
			expect(error.mock.calls).toEqual([[{ event: "index_failed", path: LOG_PATH, step: "read", reason: "over 1 MB" }]]);
		});
	});

	// What our code logs must never hold note content, secrets or request URLs (PRD, NFR7). These tests
	// can't see what Cloudflare adds to each event: the request's URL (spec §7).
	describe("the logs", () => {
		const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;

		it("get nothing while every note indexes", async () => {
			const spies = consoleMethods.map((method) => vi.spyOn(console, method));
			github.addFile(LOG_PATH, LOG_TEXT);

			await push({ modified: [LOG_PATH] });
			await deliver(await delivery("ping", pingPayload()));

			for (const spy of spies) {
				expect(spy).not.toHaveBeenCalled();
			}
		});

		it("never get a note's text, a secret or a URL", async () => {
			const spies = consoleMethods.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
			// One push that writes every kind of log: a note too long, notes that fail, more than 10 notes.
			const sections = Array.from({ length: 41 }, (_, n) => `## Segredo ${n + 1}\n\nTexto secreto ${n + 1}.`);
			github.addFile("ideias/longa.md", `# Longa\n\n${sections.join("\n\n")}\n`);
			const failing = Array.from({ length: 11 }, (_, n) => `ideias/falha-${n + 1}.md`);
			for (const path of failing) {
				github.addFile(path, "# Falha\n\nTexto secreto que falha.\n");
			}
			ai.failWhen = (text) => text.includes("falha");

			await push({ modified: ["ideias/longa.md", ...failing] });
			await deliver(await delivery("push", pushPayload([{ modified: [LOG_PATH] }]), { secret: "outro-segredo" }));

			const entries = spies.flatMap((spy) => spy.mock.calls.map(([entry]) => entry as Record<string, unknown>));
			expect(entries.map((entry) => entry.event)).toEqual(expect.arrayContaining(["push_too_large", "note_too_long", "index_failed"]));
			for (const entry of entries) {
				// Each entry is one object with only these fields, so nothing else can slip in.
				expect(["event", "path", "step", "reason", "count"]).toEqual(expect.arrayContaining(Object.keys(entry)));
			}
			const logged = JSON.stringify(spies.map((spy) => spy.mock.calls));
			for (const secret of [TEST_WEBHOOK_SECRET, TEST_GITHUB_TOKEN, TEST_MCP_TOKEN, TEST_ADMIN_SECRET]) {
				expect(logged).not.toContain(secret);
			}
			expect(logged).not.toContain("secreto");
			expect(logged).not.toContain("Segredo");
			expect(logged).not.toContain("http");
		});
	});
});
