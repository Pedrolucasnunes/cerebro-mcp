import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "./helpers/fake-github";
import { ERAS, TEST_GITHUB_TOKEN, connectMcp, fakeNotesRepo, testEnv, toolText } from "./helpers/worker";

const PATH = "projetos/cerebro-mcp.md";

// Claude may speak either protocol era, so every behavior is checked with both.
describe.each(ERAS)("write_note, for a %s client", (era) => {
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

	function writeNote(path: string, content: string): Promise<CallToolResult> {
		if (!client) throw new Error("The MCP client didn't connect");
		return client.callTool({ name: "write_note", arguments: { path, content } });
	}

	/** Plays another agent that writes the note once, just as our write arrives. */
	function anotherAgentWritesOnce(path: string, content: string): void {
		let done = false;
		github.beforeWrite = () => {
			if (!done) {
				done = true;
				github.addFile(path, content);
			}
		};
	}

	it("creates a note with exactly the text given, in one commit", async () => {
		const result = await writeNote(PATH, "# Cérebro MCP\n\nAs ferramentas de escrita.\n");

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe(`Saved: ${PATH} (commit 0000001). Search catches up within a couple of minutes.`);
		expect(github.file(PATH)).toBe("# Cérebro MCP\n\nAs ferramentas de escrita.\n");
		expect(github.commits.map((commit) => commit.message)).toEqual([`write_note: ${PATH}`]);
	});

	it("replaces a note whole, against the version on the branch", async () => {
		github.addFile(PATH, "# Antes\n\nO texto antigo.\n");

		const result = await writeNote(PATH, "# Depois\n");

		expect(result.isError).toBeFalsy();
		expect(github.file(PATH)).toBe("# Depois\n");
		// The version's sha first, then the write against it (spec §6).
		expect(github.requests.map((request) => request.method)).toEqual(["GET", "PUT"]);
	});

	// Not "?": the write rules refuse it, because Windows can't create it (spec §3).
	it("writes a note with #, %, a space and accents in its name, each segment encoded", async () => {
		const path = "ideias/e agora #1 a 100% de ação.md";

		await writeNote(path, "# Nome difícil\n");

		expect(github.file(path)).toBe("# Nome difícil\n");
		const put = github.requests.find((request) => request.method === "PUT");
		expect(new URL(put?.url ?? "").pathname).toBe(
			"/repos/test-owner/test-notes/contents/ideias/e%20agora%20%231%20a%20100%25%20de%20a%C3%A7%C3%A3o.md",
		);
	});

	it.each([
		["Obsidian's trash", ".trash/ideia-velha.md"],
		["a file that isn't Markdown", "imagens/diagrama.png"],
		["more than 200 characters", `estudos/${"a".repeat(190)}.md`],
		["a backslash", "notas\\windows.md"],
		["a line break", "notas/linha\nnova.md"],
		["a question mark, which Windows refuses", "estudos/Por que Workers?.md"],
		["a name Windows reserves", "projetos/con.md"],
	])("refuses to write a path with %s, without calling GitHub", async (_case, path) => {
		const result = await writeNote(path, "# Nada\n");

		expect(result.isError).toBe(true);
		expect(github.requests).toHaveLength(0);
	});

	// The model reads the rules in the error and fixes the name on its own, without asking me (spec §3).
	it("says which characters and names Windows refuses, and asks for another name", async () => {
		const result = await writeNote("estudos/Por que Workers?.md", "# Por que Workers?\n");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain('< > : " | ? *');
		expect(toolText(result)).toContain("CON, PRN, AUX, NUL, COM1 to COM9, LPT0 to LPT9, CONIN$ or CONOUT$");
		expect(toolText(result)).toContain("choose another name on your own");
	});

	it("writes nothing when the note changed at the same moment (409), and says to read it again", async () => {
		github.addFile(PATH, "# Antes\n");
		anotherAgentWritesOnce(PATH, "# De outro agente\n");

		const result = await writeNote(PATH, "# Depois\n");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("Read it");
		// GitHub's docs: writes at the same moment conflict, even on other notes. The message says both.
		expect(toolText(result)).toContain("or another write reached GitHub at the same moment");
		expect(github.file(PATH)).toBe("# De outro agente\n");
	});

	it("writes nothing when another agent created the note at the same moment", async () => {
		anotherAgentWritesOnce(PATH, "# De outro agente\n");

		const result = await writeNote(PATH, "# Minha versão\n");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("Read it");
		expect(github.file(PATH)).toBe("# De outro agente\n");
	});

	it("turns a 500 from GitHub into a tool error that names it, and writes nothing", async () => {
		github.addFile(PATH, "# Antes\n");
		github.failWritesWith = 500;

		const result = await writeNote(PATH, "# Depois\n");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("500");
		expect(toolText(result)).not.toContain(TEST_GITHUB_TOKEN);
		expect(github.file(PATH)).toBe("# Antes\n");
	});

	// A token that can only read gets 403 on every write.
	it("says the token needs write access when GitHub refuses the write with 403", async () => {
		github.addFile(PATH, "# Antes\n");
		github.failWritesWith = 403;

		const result = await writeNote(PATH, "# Depois\n");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("Contents read and write access");
		expect(github.file(PATH)).toBe("# Antes\n");
	});

	it("says GITHUB_TOKEN is missing, without calling GitHub", async () => {
		const clientWithoutToken = await connectMcp({ era, env: { ...testEnv, GITHUB_TOKEN: undefined } });

		const result = await clientWithoutToken.callTool({ name: "write_note", arguments: { path: PATH, content: "# X\n" } });

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("GITHUB_TOKEN");
		expect(github.requests).toHaveLength(0);
		await clientWithoutToken.close();
	});

	it("tells clients it can destroy what's there, and only in the notes", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();

		expect(tools.find((tool) => tool.name === "write_note")?.annotations).toEqual({
			readOnlyHint: false,
			destructiveHint: true,
			openWorldHint: false,
		});
	});
});
