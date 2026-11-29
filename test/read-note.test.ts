import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "./helpers/fake-github";
import { ERAS, TEST_GITHUB_TOKEN, TEST_MCP_TOKEN, connectMcp, fakeNotesRepo, testEnv, toolText } from "./helpers/worker";

// Claude may speak either protocol era, so every behavior is checked with both.
describe.each(ERAS)("read_note, for a %s client", (era) => {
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

	function readNote(path: string): Promise<CallToolResult> {
		if (!client) throw new Error("The MCP client didn't connect");
		return client.callTool({ name: "read_note", arguments: { path } });
	}

	it("returns the whole note, accents and line breaks included", async () => {
		// Longer than one 60-character line of GitHub's base64, and with letters UTF-8 writes in 2 bytes.
		const note = "# Decisões: aprovaoab\n\n## 2026-11-25: v1 sem login\n\nAs provas são públicas; o diagnóstico é pago.\n";
		github.addFile("decisoes/aprovaoab.md", note);

		const result = await readNote("decisoes/aprovaoab.md");

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe(note);
	});

	it("returns a note of almost 1 MB whole", async () => {
		// About 950 KB of UTF-8, which GitHub sends as some 21,000 lines of base64.
		const note = `# Grande\n\n${"Ação e decisão. ".repeat(50_000)}\n`;
		github.addFile("estudos/grande.md", note);

		const result = await readNote("estudos/grande.md");

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe(note);
	});

	it("reads NOTES_REPO at NOTES_BRANCH, with one GitHub call", async () => {
		github.addFile("decisoes/aprovaoab.md");

		await readNote("decisoes/aprovaoab.md");

		expect(github.requests).toHaveLength(1);
		const url = new URL(github.requests[0]?.url ?? "");
		expect(url.pathname).toBe("/repos/test-owner/test-notes/contents/decisoes/aprovaoab.md");
		expect(url.searchParams.get("ref")).toBe("test-branch");
	});

	// Each segment is URL-encoded (spec §3). Unencoded, "?" and "#" would end the path, "%" would start
	// an escape ("a%20b" would become "a b"), and a backslash would read as a "/".
	it.each([
		["spaces and accents", "estudos/dúvidas de ação.md", "estudos/d%C3%BAvidas%20de%20a%C3%A7%C3%A3o.md"],
		["a question mark", "ideias/e agora?.md", "ideias/e%20agora%3F.md"],
		["a hash", "projetos/c# básico.md", "projetos/c%23%20b%C3%A1sico.md"],
		["a percent sign", "ideias/100% certo.md", "ideias/100%25%20certo.md"],
		["what looks like an escape", "ideias/a%20b.md", "ideias/a%2520b.md"],
		["a backslash", "notas\\windows.md", "notas%5Cwindows.md"],
	])("reads a note with %s in its name, each segment encoded", async (_case, path, encoded) => {
		github.addFile(path, `# ${path}\n`);

		const result = await readNote(path);

		expect(toolText(result)).toBe(`# ${path}\n`);
		expect(new URL(github.requests[0]?.url ?? "").pathname).toBe(`/repos/test-owner/test-notes/contents/${encoded}`);
	});

	it("reads a note whose path is over 200 characters: list_notes shows it, so it can be read", async () => {
		const path = `estudos/${"a".repeat(240)}.md`;
		github.addFile(path, "# Longa\n");

		const result = await readNote(path);

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe("# Longa\n");
	});

	it.each([
		["Obsidian's trash", ".trash/ideia-velha.md"],
		["a file that isn't Markdown", "imagens/diagrama.png"],
		["a step out of the repo", "../segredos.md"],
		["a leading slash", "/decisoes/aprovaoab.md"],
	])("refuses %s without calling GitHub", async (_case, path) => {
		github.addFile(path.replace(/^\//, ""), "# Not for the tools\n");

		const result = await readNote(path);

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain(path);
		expect(github.requests).toHaveLength(0);
	});

	it("says there's no note at a path GitHub doesn't have", async () => {
		github.addFile("decisoes/aprovaoab.md");

		const result = await readNote("decisoes/outra.md");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("No note at decisoes/outra.md");
	});

	// A folder's name can end in .md too. GitHub answers a folder with what's in it, not with a file.
	it("says there's no note at a path that is a folder", async () => {
		github.addFile("projetos/plano.md/v1.md", "# V1\n");

		const result = await readNote("projetos/plano.md");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("No note at projetos/plano.md");
	});

	it("says a note over 1 MB is too big to read, instead of answering with no text", async () => {
		github.addFile("estudos/enorme.md", "a".repeat(1024 * 1024 + 1));

		const result = await readNote("estudos/enorme.md");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("1 MB");
	});

	it.each([401, 500])("turns a %i from GitHub into a tool error that names it, with no secret in it", async (status) => {
		github.addFile("decisoes/aprovaoab.md");
		github.failWith = status;

		const result = await readNote("decisoes/aprovaoab.md");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain(String(status));
		expect(toolText(result)).not.toContain(TEST_GITHUB_TOKEN);
		expect(toolText(result)).not.toContain(TEST_MCP_TOKEN);
	});

	it("turns a network failure into a tool error that says what happened", async () => {
		github.addFile("decisoes/aprovaoab.md");
		github.networkDown = true;

		const result = await readNote("decisoes/aprovaoab.md");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("Network connection lost");
	});

	it("says GITHUB_TOKEN is missing, without calling GitHub", async () => {
		const clientWithoutToken = await connectMcp({ era, env: { ...testEnv, GITHUB_TOKEN: undefined } });

		const result = await clientWithoutToken.callTool({ name: "read_note", arguments: { path: "decisoes/aprovaoab.md" } });

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("GITHUB_TOKEN");
		expect(github.requests).toHaveLength(0);
		await clientWithoutToken.close();
	});

	it("tells clients it only reads, and only from the notes", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();

		expect(tools.find((tool) => tool.name === "read_note")?.annotations).toEqual({
			readOnlyHint: true,
			openWorldHint: false,
		});
	});
});
