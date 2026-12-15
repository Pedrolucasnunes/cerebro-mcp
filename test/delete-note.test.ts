import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "./helpers/fake-github";
import { ERAS, TEST_GITHUB_TOKEN, connectMcp, fakeNotesRepo, testEnv, toolText } from "./helpers/worker";

const PATH = "ideias/2026-11-20-velha.md";

// Claude may speak either protocol era, so every behavior is checked with both.
describe.each(ERAS)("delete_note, for a %s client", (era) => {
	let github: FakeGitHub;
	let client: Client | undefined;

	beforeEach(async () => {
		github = fakeNotesRepo();
		vi.spyOn(globalThis, "fetch").mockImplementation(github.fetch);
		client = await connectMcp({ era });
	});

	afterEach(async () => {
		await client?.close();
		client = undefined;
		vi.restoreAllMocks();
	});

	function deleteNote(path: string): Promise<CallToolResult> {
		if (!client) throw new Error("The MCP client didn't connect");
		return client.callTool({ name: "delete_note", arguments: { path } });
	}

	it("deletes the note in one commit, and leaves the others", async () => {
		github.addFile(PATH, "# Velha\n");
		github.addFile("ideias/2026-11-21-nova.md", "# Nova\n");

		const result = await deleteNote(PATH);

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe(`Deleted: ${PATH}. Search catches up within a couple of minutes.`);
		expect(github.file(PATH)).toBeUndefined();
		expect(github.file("ideias/2026-11-21-nova.md")).toBe("# Nova\n");
		expect(github.commits.map((commit) => commit.message)).toEqual([`delete_note: ${PATH}`]);
	});

	// "?" too: delete_note follows the read rules, so it deletes names Windows refuses (spec §3).
	it("deletes a note with ?, #, %, a space and accents in its name, each segment encoded", async () => {
		const path = "ideias/e agora? #1 a 100% de ação.md";
		github.addFile(path, "# Nome difícil\n");

		await deleteNote(path);

		expect(github.file(path)).toBeUndefined();
		const request = github.requests.find((sent) => sent.method === "DELETE");
		expect(new URL(request?.url ?? "").pathname).toBe(
			"/repos/test-owner/test-notes/contents/ideias/e%20agora%3F%20%231%20a%20100%25%20de%20a%C3%A7%C3%A3o.md",
		);
	});

	it("says there's no note at a path GitHub doesn't have, and deletes nothing", async () => {
		github.addFile("ideias/2026-11-21-nova.md");

		const result = await deleteNote(PATH);

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain(`No note at ${PATH}`);
		expect(github.requests.filter((request) => request.method === "DELETE")).toHaveLength(0);
	});

	// The read rules still apply: delete_note reaches only notes.
	it.each([
		["Obsidian's trash", ".trash/ideia-velha.md"],
		["a file that isn't Markdown", "imagens/diagrama.png"],
		["a path with a leading slash", "/ideias/velha.md"],
		["a path with an empty folder name", "ideias//velha.md"],
	])("refuses to delete %s, without calling GitHub", async (_case, path) => {
		github.addFile(path, "# Fica\n");

		const result = await deleteNote(path);

		expect(result.isError).toBe(true);
		expect(github.requests).toHaveLength(0);
		expect(github.file(path)).toBe("# Fica\n");
	});

	// A delete creates no name, so the write rules don't apply: deleting is how to get rid of a note
	// whose name breaks them, made outside MCP (spec §3). The app still asks before it deletes.
	it.each([
		["a name Windows refuses", "ideias/e agora?.md"],
		["more than 200 characters", `estudos/${"a".repeat(190)}.md`],
		["a backslash", "notas\\windows.md"],
		["a control character", "notas/sino\u0007.md"],
		["a COM¹ folder", "com¹/nota.md"],
	])("deletes a note with %s, which only the write rules refuse", async (_case, path) => {
		github.addFile(path, "# Velha\n");

		const result = await deleteNote(path);

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe(`Deleted: ${path}. Search catches up within a couple of minutes.`);
		expect(github.file(path)).toBeUndefined();
	});

	it("deletes nothing when the note changed at the same moment (409), and says to read it again", async () => {
		github.addFile(PATH, "# Velha\n");
		let done = false;
		github.beforeWrite = () => {
			if (!done) {
				done = true;
				github.addFile(PATH, "# Mudada por outro agente\n");
			}
		};

		const result = await deleteNote(PATH);

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("Read it");
		// GitHub's docs: writes at the same moment conflict, even on other notes. The message says both.
		expect(toolText(result)).toContain("or another write reached GitHub at the same moment");
		expect(github.file(PATH)).toBe("# Mudada por outro agente\n");
	});

	it("says there's no note when another agent deleted it at the same moment", async () => {
		github.addFile(PATH, "# Velha\n");
		github.beforeWrite = () => github.removeFile(PATH);

		const result = await deleteNote(PATH);

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain(`No note at ${PATH}`);
	});

	it("turns a 500 from GitHub into a tool error that names it, and deletes nothing", async () => {
		github.addFile(PATH, "# Velha\n");
		github.failWritesWith = 500;

		const result = await deleteNote(PATH);

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("500");
		expect(toolText(result)).not.toContain(TEST_GITHUB_TOKEN);
		expect(github.file(PATH)).toBe("# Velha\n");
	});

	it("says GITHUB_TOKEN is missing, without calling GitHub", async () => {
		const clientWithoutToken = await connectMcp({ era, env: { ...testEnv, GITHUB_TOKEN: undefined } });

		const result = await clientWithoutToken.callTool({ name: "delete_note", arguments: { path: PATH } });

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("GITHUB_TOKEN");
		expect(github.requests).toHaveLength(0);
		await clientWithoutToken.close();
	});

	it("tells clients it destroys, that repeating it changes nothing more, and only in the notes", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();

		expect(tools.find((tool) => tool.name === "delete_note")?.annotations).toEqual({
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: true,
			openWorldHint: false,
		});
	});
});
