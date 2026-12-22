import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "../scripts/lib/connect.ts";
import { runEval } from "../scripts/lib/eval.ts";
import type { GoldenCase } from "../scripts/lib/golden.ts";
import { MEASUREMENT_SENTENCE, MEASUREMENT_SLUG } from "../scripts/lib/marker.ts";
import type { Env } from "../src/env";
import { FakeAi, QUERY_VECTOR, vectorScoring } from "./helpers/fake-ai";
import type { FakeGitHub } from "./helpers/fake-github";
import { FakeVectorize } from "./helpers/fake-vectorize";
import { delivery, pushPayload } from "./helpers/webhook";
import { TEST_MCP_TOKEN, envWithIndex, fakeNotesRepo, fetchWorker, fetchWorkerWithBackground } from "./helpers/worker";

/**
 * Every made-up question here has this word, and the fake Workers AI embeds them all as QUERY_VECTOR,
 * so each note's score against any question is the one `pushNotes` gives it. The golden set itself is
 * private (spec §11.1) and never in a test.
 */
const QUESTION = "pergunta";

/** Six notes, closest first: a search with `limit` 5 returns the first five. */
const SIX_NOTES = { "notas/a.md": 0.9, "notas/b.md": 0.8, "notas/c.md": 0.7, "notas/d.md": 0.6, "notas/e.md": 0.5, "notas/f.md": 0.4 };

/** A measurement idea, as measure.ts names one (spec §11.2). */
const MEASUREMENT_IDEA = `ideias/2026-12-22-${MEASUREMENT_SLUG}-k3x9q2-rodada-1.md`;

describe("runEval", () => {
	let github: FakeGitHub;
	let ai: FakeAi;
	let vectorize: FakeVectorize;
	let env: Env;
	let client: Client | undefined;

	beforeEach(async () => {
		github = fakeNotesRepo();
		vi.spyOn(globalThis, "fetch").mockImplementation(github.fetch);
		ai = new FakeAi();
		ai.embedAs(QUESTION, QUERY_VECTOR);
		vectorize = new FakeVectorize();
		env = envWithIndex(ai, vectorize);
		// The script's own connection, with the Worker in-process instead of on the network.
		client = await connect("https://cerebro.test", TEST_MCP_TOKEN, "cerebro-eval", (url, init) => fetchWorker(String(url), init, env));
	});

	afterEach(async () => {
		await client?.close();
		client = undefined;
		vi.restoreAllMocks();
	});

	function connected(): Client {
		if (!client) throw new Error("The MCP client didn't connect");
		return client;
	}

	/** Commits notes and indexes them through the push webhook, each with its score against the questions. */
	async function pushNotes(scores: Record<string, number>): Promise<void> {
		for (const [path, score] of Object.entries(scores)) {
			const content = `Conteúdo de ${path}`;
			github.addFile(path, `# Nota\n\n${content}\n`);
			ai.embedAs(content, vectorScoring(score));
		}
		const { background } = await fetchWorkerWithBackground("/github-webhook", await delivery("push", pushPayload([{ added: Object.keys(scores) }])), env);
		await background;
	}

	function question(line: number, expected: string[], kind = "meaning"): GoldenCase {
		return { line, query: `${QUESTION} da linha ${line}`, expected, kind };
	}

	function searchesMade(): number {
		return vectorize.calls.filter((call) => call.method === "query").length;
	}

	it("scores each case from the paths in search_notes' structured results", async () => {
		await pushNotes(SIX_NOTES);
		const cases = [question(1, ["notas/a.md"]), question(2, ["notas/c.md", "notas/b.md"]), question(4, ["notas/f.md"], "exact")];
		const topFive = ["notas/a.md", "notas/b.md", "notas/c.md", "notas/d.md", "notas/e.md"];

		const results = await runEval(connected(), cases);

		expect(results).toEqual([
			{ golden: cases[0], paths: topFive, hit: true, reciprocalRank: 1 },
			// notas/b.md comes back 2nd, before notas/c.md: the first result in the list sets the rank.
			{ golden: cases[1], paths: topFive, hit: true, reciprocalRank: 1 / 2 },
			{ golden: cases[2], paths: topFive, hit: false, reciprocalRank: 0 },
		]);
	});

	// The MCP client checks a result against the tool's outputSchema only once it has the tools (ADR 013).
	it("lists the tools before anything else, then asks search_notes for five notes per case", async () => {
		await pushNotes(SIX_NOTES);
		const listTools = vi.spyOn(connected(), "listTools");
		const callTool = vi.spyOn(connected(), "callTool");

		await runEval(connected(), [question(1, ["notas/a.md"]), question(2, ["notas/b.md"])]);

		expect(listTools).toHaveBeenCalled();
		expect(listTools.mock.invocationCallOrder[0]).toBeLessThan(callTool.mock.invocationCallOrder[0] ?? 0);
		const searches = callTool.mock.calls.filter(([params]) => params.name === "search_notes");
		expect(searches.map(([params]) => params.arguments)).toEqual([
			{ query: `${QUESTION} da linha 1`, limit: 5 },
			{ query: `${QUESTION} da linha 2`, limit: 5 },
		]);
	});

	// measure.ts writes ideas into the real notes (spec §11.2): none may enter an eval number.
	it("refuses to start while a measurement idea is in the notes", async () => {
		await pushNotes(SIX_NOTES);
		github.addFile(MEASUREMENT_IDEA, `# Medição\n\n${MEASUREMENT_SENTENCE}\n`);

		await expect(runEval(connected(), [question(1, ["notas/a.md"])])).rejects.toThrow(MEASUREMENT_IDEA);
		expect(searchesMade()).toBe(0);
	});

	// A deleted note stays in search for minutes (spec §3), so the notes alone don't settle it.
	it("stops when a measurement idea comes back in a search, though it's gone from the notes", async () => {
		await pushNotes({ ...SIX_NOTES, [MEASUREMENT_IDEA]: 0.95 });
		// Deleted, with no push yet: it's out of the notes and still in the index.
		github.removeFile(MEASUREMENT_IDEA);

		await expect(runEval(connected(), [question(1, ["notas/a.md"])])).rejects.toThrow(`A measurement idea is still in search (${MEASUREMENT_IDEA})`);
	});

	// A typo would count as a miss forever.
	it("refuses to start when an expected path isn't a note, naming its line", async () => {
		await pushNotes(SIX_NOTES);

		await expect(runEval(connected(), [question(1, ["notas/a.md"]), question(7, ["notas/b.md", "notas/sumiu.md"])])).rejects.toThrow(
			"Line 7 expects notas/sumiu.md, which isn't a note.",
		);
		expect(searchesMade()).toBe(0);
	});

	// Nothing tries again (CLAUDE.md, rule 6), and the question is private, so the message names its line.
	it("stops at a search that fails, naming the line and not the question", async () => {
		await pushNotes(SIX_NOTES);
		vectorize.failOn = "query";

		const error: unknown = await runEval(connected(), [question(3, ["notas/a.md"])]).catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/^Line 3: search_notes failed: Couldn't search: Vectorize/);
		expect((error as Error).message).not.toContain(QUESTION);
		expect(searchesMade()).toBe(1);
	});
});

describe("connect", () => {
	// Pinned to 2026-07-28, every request names its method in a header, which the logs can group by.
	it("connects as a 2026-07-28 client that sends the token and its own User-Agent", async () => {
		const env = envWithIndex(new FakeAi(), new FakeVectorize());
		const github = fakeNotesRepo();
		github.addFile("nota.md");
		vi.spyOn(globalThis, "fetch").mockImplementation(github.fetch);
		const requests: Request[] = [];
		const client = await connect("https://cerebro.test", TEST_MCP_TOKEN, "cerebro-eval", (url, init) => {
			requests.push(new Request(url, init));
			return fetchWorker(String(url), init, env);
		});

		try {
			await client.callTool({ name: "list_notes", arguments: {} });
		} finally {
			await client.close();
			vi.restoreAllMocks();
		}

		expect(requests.length).toBeGreaterThan(0);
		for (const request of requests) {
			expect(request.headers.get("Authorization")).toBe(`Bearer ${TEST_MCP_TOKEN}`);
			expect(request.headers.get("User-Agent")).toBe("cerebro-eval");
		}
		expect(requests.map((request) => [request.headers.get("MCP-Protocol-Version"), request.headers.get("Mcp-Method"), request.headers.get("Mcp-Name")])).toContainEqual([
			"2026-07-28",
			"tools/call",
			"list_notes",
		]);
	});
});
