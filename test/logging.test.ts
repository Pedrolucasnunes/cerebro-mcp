import { afterEach, describe, expect, it, vi } from "vitest";
import { connectMcp, fakeNotesRepo, fetchWorker, mcpInitialize } from "./helpers/worker";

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

		const client = await connectMcp();
		await client.callTool({ name: "list_notes", arguments: {} });
		// Each tool, once when it works and once when it refuses.
		await client.callTool({ name: "read_note", arguments: { path: "decisoes/aprovaoab.md" } });
		await client.callTool({ name: "read_note", arguments: { path: ".trash/x.md" } });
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
		await client.close();

		for (const spy of spies) {
			expect(spy).not.toHaveBeenCalled();
		}
	});
});
