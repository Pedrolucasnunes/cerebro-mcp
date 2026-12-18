import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vectorIds } from "../src/indexer";
import { FakeAi, QUERY_VECTOR, vectorScoring } from "./helpers/fake-ai";
import type { FakeGitHub } from "./helpers/fake-github";
import { FakeVectorize } from "./helpers/fake-vectorize";
import { delivery, pushPayload } from "./helpers/webhook";
import { ERAS, connectMcp, envWithIndex, fakeNotesRepo, fetchWorkerWithBackground, toolText } from "./helpers/worker";

/** The query most tests ask. The fake Workers AI embeds it as QUERY_VECTOR. */
const QUERY = "O que eu decidi sobre o plano grátis?";

/** One note in the structured result (spec §5.4). */
interface Note {
	path: string;
	heading: string;
	score: number;
	text: string;
}

// Claude may speak either protocol era, so every behavior is checked with both.
describe.each(ERAS)("search_notes, for a %s client", (era) => {
	let github: FakeGitHub;
	let ai: FakeAi;
	let vectorize: FakeVectorize;
	let client: Client | undefined;

	beforeEach(async () => {
		github = fakeNotesRepo();
		vi.spyOn(globalThis, "fetch").mockImplementation(github.fetch);
		ai = new FakeAi();
		ai.embedAs(QUERY, QUERY_VECTOR);
		vectorize = new FakeVectorize();
		client = await connectMcp({ era, env: envWithIndex(ai, vectorize) });
	});

	afterEach(async () => {
		await client?.close();
		client = undefined;
		vi.restoreAllMocks();
	});

	function search(args: Record<string, unknown>): Promise<CallToolResult> {
		if (!client) throw new Error("The MCP client didn't connect");
		return client.callTool({ name: "search_notes", arguments: args });
	}

	/** The notes a search returned, from its structured result. */
	function notesIn(result: CallToolResult): Note[] {
		const structured = result.structuredContent as { results?: Note[] } | undefined;
		if (!structured?.results) {
			throw new Error(`Expected structured results, got ${JSON.stringify(result)}`);
		}
		return structured.results;
	}

	/**
	 * Puts a note's passages straight in the index, the way the indexer writes them (spec §4.2), each
	 * with the score it gets against QUERY.
	 */
	async function index(path: string, passages: { heading: string; score: number }[]): Promise<void> {
		const ids = await vectorIds(path);
		await vectorize.upsert(
			passages.map(({ heading, score }, seq) => ({
				id: ids[seq] ?? "",
				values: vectorScoring(score),
				metadata: { path, seq, heading, text: `Trecho ${seq} de ${path}` },
			})),
		);
		// Only the search's own calls matter to the tests.
		vectorize.calls.length = 0;
	}

	it("returns, per note, its best passage with that passage's heading and score, closest first", async () => {
		await index("decisoes/cerebro-mcp.md", [
			{ heading: "2026-12-14: bge-m3", score: 0.6 },
			{ heading: "2026-12-15: Workers Free", score: 0.9 },
		]);
		await index("ideias/2026-11-25-cerebro.md", [{ heading: "Cérebro", score: 0.7 }]);

		const result = await search({ query: QUERY });

		expect(result.isError).toBeFalsy();
		expect(notesIn(result)).toEqual([
			{ path: "decisoes/cerebro-mcp.md", heading: "2026-12-15: Workers Free", score: expect.closeTo(0.9), text: "Trecho 1 de decisoes/cerebro-mcp.md" },
			{ path: "ideias/2026-11-25-cerebro.md", heading: "Cérebro", score: expect.closeTo(0.7), text: "Trecho 0 de ideias/2026-11-25-cerebro.md" },
		]);
	});

	it("returns 5 notes, or as many as asked for, from 1 to 10", async () => {
		for (let position = 0; position < 12; position++) {
			await index(`notas/${position}.md`, [{ heading: "Nota", score: 0.9 - position / 20 }]);
		}

		expect(notesIn(await search({ query: QUERY })).map((note) => note.path)).toEqual(["notas/0.md", "notas/1.md", "notas/2.md", "notas/3.md", "notas/4.md"]);
		expect(notesIn(await search({ query: QUERY, limit: 1 })).map((note) => note.path)).toEqual(["notas/0.md"]);
		expect(notesIn(await search({ query: QUERY, limit: 10 }))).toHaveLength(10);
	});

	// Two long notes fill the 50 closest passages, so a third note, farther away, is left out (spec §10).
	it("returns fewer notes than the limit when the 50 closest passages come from fewer notes", async () => {
		await index("estudos/longa-1.md", Array.from({ length: 30 }, (_, seq) => ({ heading: `Parte ${seq}`, score: 0.9 - seq / 100 })));
		await index("estudos/longa-2.md", Array.from({ length: 30 }, (_, seq) => ({ heading: `Parte ${seq}`, score: 0.85 - seq / 100 })));
		await index("ideias/outra.md", [{ heading: "Outra", score: 0.4 }]);

		const result = await search({ query: QUERY, limit: 5 });

		expect(notesIn(result).map((note) => note.path)).toEqual(["estudos/longa-1.md", "estudos/longa-2.md"]);
	});

	// 50 is the most a V2 index returns with the metadata; the values would only slow the answer (ADR 012).
	it("asks Vectorize for the 50 closest passages with their metadata, and without their values", async () => {
		await search({ query: QUERY });

		expect(vectorize.calls).toEqual([{ method: "query", options: { topK: 50, returnMetadata: "all" } }]);
	});

	// bge-m3 "no longer requires adding instructions to the queries" (its model card).
	it("embeds the query as it came, with the model that embedded the passages", async () => {
		await search({ query: QUERY });

		expect(ai.calls).toEqual([{ model: "@cf/baai/bge-m3", inputs: { text: [QUERY], truncate_inputs: true } }]);
	});

	// MCP: "a tool that returns structured content SHOULD also return the serialized JSON in a TextContent block".
	it("answers with the same JSON as text, for clients that read only the text", async () => {
		await index("decisoes/cerebro-mcp.md", [{ heading: "2026-12-15: Workers Free", score: 0.9 }]);

		const result = await search({ query: QUERY });

		expect(result.content).toHaveLength(1);
		expect(JSON.parse(toolText(result))).toEqual(result.structuredContent);
	});

	it("returns no notes, and no error, while the index is empty", async () => {
		const result = await search({ query: QUERY });

		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toEqual({ results: [] });
	});

	it.each([
		["no query", { limit: 5 }],
		["an empty query", { query: "" }],
		["a limit of 0", { query: QUERY, limit: 0 }],
		["a limit of 11", { query: QUERY, limit: 11 }],
		["a limit that isn't a whole number", { query: QUERY, limit: 2.5 }],
	])("refuses %s, without embedding or querying anything", async (_case, args) => {
		const result = await search(args);

		expect(result.isError).toBe(true);
		expect(ai.calls).toHaveLength(0);
		expect(vectorize.calls).toHaveLength(0);
	});

	// The tool's own words, not just the error's: the MCP SDK would also turn an error the tool let
	// through into a tool error, with only the binding's message, which may not name the service.
	it("says Workers AI failed, without trying again, asking Vectorize or repeating the query", async () => {
		ai.failWhen = () => true;

		const result = await search({ query: QUERY });

		expect(result.isError).toBe(true);
		expect(toolText(result)).toMatch(/^Couldn't search: Workers AI/);
		expect(toolText(result)).not.toContain(QUERY);
		expect(ai.calls).toHaveLength(1);
		expect(vectorize.calls).toHaveLength(0);
	});

	it("says Vectorize failed, without trying again or repeating the query", async () => {
		vectorize.failOn = "query";

		const result = await search({ query: QUERY });

		expect(result.isError).toBe(true);
		expect(toolText(result)).toMatch(/^Couldn't search: Vectorize/);
		expect(toolText(result)).not.toContain(QUERY);
		expect(ai.calls).toHaveLength(1);
		expect(vectorize.calls).toHaveLength(1);
	});

	it("tells clients it only reads, and only from the notes", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();

		expect(tools.find((tool) => tool.name === "search_notes")?.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
	});

	it("tells the model what it does, in the words of spec §3", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();

		expect(tools.find((tool) => tool.name === "search_notes")?.description).toBe(
			"Searches my notes by meaning and returns, per note, the best passage and its section. Use it before answering anything about my projects, decisions, studies or ideas. The closest notes always come back, even when none is relevant: judge them before using them. To read a whole note, call read_note.",
		);
	});

	it("tells clients the shape of its results, which a real result matches", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();
		await index("decisoes/cerebro-mcp.md", [{ heading: "2026-12-15: Workers Free", score: 0.9 }]);

		// Once it has listed the tools, the SDK's client checks each result against the outputSchema it
		// got, and fails the call if it doesn't match (ADR 013).
		await expect(search({ query: QUERY })).resolves.toMatchObject({ structuredContent: { results: [{ path: "decisoes/cerebro-mcp.md" }] } });
		expect(tools.find((tool) => tool.name === "search_notes")?.outputSchema).toMatchObject({
			type: "object",
			properties: {
				results: {
					type: "array",
					items: {
						type: "object",
						properties: { path: { type: "string" }, heading: { type: "string" }, score: { type: "number" }, text: { type: "string" } },
						required: ["path", "heading", "score", "text"],
					},
				},
			},
			required: ["results"],
		});
	});

	// The build plan's "done when" (spec §12): "O que eu decidi sobre…" finds the decision.
	it("finds the decision a push indexed, when asked what I decided", async () => {
		const log = "decisoes/cerebro-mcp.md";
		github.addFile(log, "# Decisões: cerebro-mcp\n\n## 2026-12-14: bge-m3\n\nO modelo é multilíngue, e as notas são em português.\n\n## 2026-12-15: Workers Free\n\nFicamos no plano grátis da Cloudflare: custo zero.\n");
		github.addFile("ideias/2026-11-25-cerebro.md", "# Cérebro\n\nUm servidor MCP para as minhas notas.\n");
		// The fake's stand-in for meaning: the passage about the free plan embeds as the question does.
		ai.embedAs("plano grátis", QUERY_VECTOR);
		const { response, background } = await fetchWorkerWithBackground(
			"/github-webhook",
			await delivery("push", pushPayload([{ added: [log, "ideias/2026-11-25-cerebro.md"] }])),
			envWithIndex(ai, vectorize),
		);
		expect(response.status).toBe(202);
		await background;

		const [first] = notesIn(await search({ query: QUERY }));

		expect(first).toEqual({ path: log, heading: "2026-12-15: Workers Free", score: expect.closeTo(1), text: "Ficamos no plano grátis da Cloudflare: custo zero." });
	});
});
