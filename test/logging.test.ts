import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAi, vectorScoring } from "./helpers/fake-ai";
import { FakeVectorize } from "./helpers/fake-vectorize";
import { connectMcp, envWithIndex, fakeNotesRepo, fetchWorker, mcpInitialize } from "./helpers/worker";

afterEach(() => {
	vi.restoreAllMocks();
});

// Logs must never hold note content, queries or secrets (PRD, NFR7), and every MCP request carries
// MCP_TOKEN in its Authorization header. The simplest way to be sure: the MCP route writes no logs
// at all (spec §7).
describe("the logs", () => {
	it("get nothing while the Worker serves, rejects or fails a request", async () => {
		const github = fakeNotesRepo();
		github.addFile("decisoes/aprovaoab.md");
		vi.spyOn(globalThis, "fetch").mockImplementation(github.fetch);
		const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
		const spies = consoleMethods.map((method) => vi.spyOn(console, method));

		const ai = new FakeAi();
		const vectorize = new FakeVectorize();
		await vectorize.upsert([{ id: "a:0", values: vectorScoring(0.9), metadata: { path: "decisoes/aprovaoab.md", seq: 0, heading: "H", text: "Texto." } }]);
		const client = await connectMcp({ env: envWithIndex(ai, vectorize) });
		await client.callTool({ name: "list_notes", arguments: {} });
		// Each tool, once when it works and once when it refuses.
		await client.callTool({ name: "read_note", arguments: { path: "decisoes/aprovaoab.md" } });
		await client.callTool({ name: "read_note", arguments: { path: ".trash/x.md" } });
		// The query is content too (NFR7). The first search must find the note, or this case tests nothing.
		const found = await client.callTool({ name: "search_notes", arguments: { query: "o que eu decidi?" } });
		expect(found.structuredContent).toMatchObject({ results: [{ path: "decisoes/aprovaoab.md" }] });
		await client.callTool({ name: "search_notes", arguments: { query: "" } });
		await client.callTool({ name: "save_idea", arguments: { title: "Ideia", content: "Texto." } });
		await client.callTool({ name: "record_decision", arguments: { project: "AprovaOAB", decision: "D", reason: "R" } });
		await client.callTool({ name: "record_decision", arguments: { project: "!!!", decision: "D", reason: "R" } });
		await client.callTool({ name: "write_note", arguments: { path: "projetos/x.md", content: "# X\n" } });
		await client.callTool({ name: "write_note", arguments: { path: "notas\\x.md", content: "# X\n" } });
		await client.callTool({ name: "edit_note", arguments: { path: "projetos/x.md", old_text: "# X", new_text: "# Y" } });
		await client.callTool({ name: "edit_note", arguments: { path: "projetos/x.md", old_text: "nada", new_text: "y" } });
		await client.callTool({ name: "delete_note", arguments: { path: "projetos/x.md" } });
		await client.callTool({ name: "delete_note", arguments: { path: "projetos/x.md" } });
		await fetchWorker("/mcp", mcpInitialize(`Bearer ${"f".repeat(48)}`));
		github.failWith = 500;
		await client.callTool({ name: "list_notes", arguments: {} });
		github.networkDown = true;
		await client.callTool({ name: "list_notes", arguments: {} });
		// And when each service search depends on fails.
		ai.failWhen = () => true;
		await client.callTool({ name: "search_notes", arguments: { query: "o que eu decidi?" } });
		ai.failWhen = undefined;
		vectorize.failOn = "query";
		await client.callTool({ name: "search_notes", arguments: { query: "o que eu decidi?" } });
		await client.close();

		for (const spy of spies) {
			expect(spy).not.toHaveBeenCalled();
		}
	});
});
