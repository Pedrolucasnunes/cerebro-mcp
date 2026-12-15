import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "./helpers/fake-github";
import { ERAS, TEST_GITHUB_TOKEN, connectMcp, fakeNotesRepo, testEnv, toolText } from "./helpers/worker";

const PATH = "projetos/plano.md";
const NOTE = "# Plano\n\nUsar Cloudflare.\n\nMedir tudo.\n";

// Claude may speak either protocol era, so every behavior is checked with both.
describe.each(ERAS)("edit_note, for a %s client", (era) => {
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

	function editNote(path: string, oldText: string, newText: string): Promise<CallToolResult> {
		if (!client) throw new Error("The MCP client didn't connect");
		return client.callTool({ name: "edit_note", arguments: { path, old_text: oldText, new_text: newText } });
	}

	it("replaces the passage, keeps the rest, in one commit", async () => {
		github.addFile(PATH, NOTE);

		const result = await editNote(PATH, "Usar Cloudflare.", "Usar Cloudflare Workers.");

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe(`Edited: ${PATH}. Search catches up within a couple of minutes.`);
		expect(github.file(PATH)).toBe("# Plano\n\nUsar Cloudflare Workers.\n\nMedir tudo.\n");
		expect(github.commits.map((commit) => commit.message)).toEqual([`edit_note: ${PATH}`]);
	});

	it("deletes the passage when new_text is empty", async () => {
		github.addFile(PATH, NOTE);

		await editNote(PATH, "\n\nMedir tudo.", "");

		expect(github.file(PATH)).toBe("# Plano\n\nUsar Cloudflare.\n");
	});

	// In JavaScript's replace(), "$&" in the replacement means "the match" and "$$" means "$"; with a
	// regular expression, "$1" means its first group.
	it("writes $&, $1 and $$ in new_text as they are", async () => {
		github.addFile(PATH, NOTE);

		await editNote(PATH, "Medir tudo.", "Custa $& ou $1 ou $$.");

		expect(github.file(PATH)).toBe("# Plano\n\nUsar Cloudflare.\n\nCusta $& ou $1 ou $$.\n");
	});

	// Some editors start a file with a byte order mark, U+FEFF. An edit changes the passage and nothing else.
	it("keeps a byte order mark at the start of the note", async () => {
		github.addFile(PATH, `﻿${NOTE}`);

		await editNote(PATH, "Usar Cloudflare.", "Usar Cloudflare Workers.");

		expect(github.file(PATH)).toBe("﻿# Plano\n\nUsar Cloudflare Workers.\n\nMedir tudo.\n");
	});

	it("changes nothing when old_text isn't in the note, and says to copy it exactly", async () => {
		github.addFile(PATH, NOTE);

		const result = await editNote(PATH, "Usar AWS.", "Outro texto.");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain(`old_text isn't in ${PATH}`);
		expect(toolText(result)).toContain("copy it exactly");
		expect(github.commits).toHaveLength(0);
	});

	it.each([
		["appears twice", "Usar"],
		// "aa" starts at both the first and the second "a" of "aaa": that's ambiguous too.
		["overlaps itself", "aa"],
	])("changes nothing when old_text %s, and says how often it appears", async (_case, oldText) => {
		github.addFile(PATH, `${NOTE}\nUsar aaa.\n`);

		const result = await editNote(PATH, oldText, "Outro texto.");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("2 times");
		expect(toolText(result)).toContain("copy more of the text around");
		expect(github.commits).toHaveLength(0);
	});

	// An empty old_text is found at every position. The input schema refuses it before the tool runs.
	it("refuses an empty old_text, without calling GitHub", async () => {
		github.addFile(PATH, NOTE);

		const result = await editNote(PATH, "", "Outro texto.");

		expect(result.isError).toBe(true);
		expect(github.requests).toHaveLength(0);
		expect(github.file(PATH)).toBe(NOTE);
	});

	it("edits a note of almost 1 MB, and keeps the rest of it", async () => {
		// About 950 KB of UTF-8: read as some 21,000 lines of base64, then sent back whole.
		const rest = "Ação e decisão. ".repeat(50_000);
		github.addFile(PATH, `${NOTE}\n${rest}\n`);

		await editNote(PATH, "Usar Cloudflare.", "Usar Cloudflare Workers.");

		expect(github.file(PATH)).toBe(`# Plano\n\nUsar Cloudflare Workers.\n\nMedir tudo.\n\n${rest}\n`);
	});

	it("writes nothing when the note changed after it was read (409), and says to read it again", async () => {
		github.addFile(PATH, NOTE);
		let done = false;
		github.beforeWrite = () => {
			if (!done) {
				done = true;
				github.addFile(PATH, `${NOTE}\nDe outro agente.\n`);
			}
		};

		const result = await editNote(PATH, "Usar Cloudflare.", "Usar Cloudflare Workers.");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("read it again");
		// GitHub's docs: writes at the same moment conflict, even on other notes. The message says both.
		expect(toolText(result)).toContain("or another write reached GitHub at the same moment");
		expect(github.file(PATH)).toBe(`${NOTE}\nDe outro agente.\n`);
	});

	it("says there's no note at a path GitHub doesn't have, and writes nothing", async () => {
		const result = await editNote(PATH, "Usar Cloudflare.", "Outro.");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain(`No note at ${PATH}`);
		expect(github.commits).toHaveLength(0);
	});

	it("says a note over 1 MB is too big to edit", async () => {
		github.addFile(PATH, "a".repeat(1024 * 1024 + 1));

		const result = await editNote(PATH, "aaa", "b");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("1 MB");
		expect(github.commits).toHaveLength(0);
	});

	// The last three are readable, but not writable (spec §3): edit_note is a write.
	it.each([
		["Obsidian's trash", ".trash/ideia-velha.md"],
		["more than 200 characters", `estudos/${"a".repeat(190)}.md`],
		["a backslash", "notas\\windows.md"],
		["a name Windows refuses", "ideias/e agora?.md"],
	])("refuses to edit a path with %s, without calling GitHub", async (_case, path) => {
		github.addFile(path, "# Fica\n");

		const result = await editNote(path, "Fica", "Muda");

		expect(result.isError).toBe(true);
		expect(github.requests).toHaveLength(0);
		expect(github.file(path)).toBe("# Fica\n");
	});

	// Made outside MCP, say on GitHub: there's no other name to choose, so the error says it can be read
	// or deleted, but not edited.
	it("says a note with a name Windows refuses can be read or deleted, but not edited through MCP", async () => {
		github.addFile("ideias/e agora?.md", "# E agora?\n");

		const result = await editNote("ideias/e agora?.md", "E agora", "E depois");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("can be read or deleted, but not changed, through MCP");
		expect(github.file("ideias/e agora?.md")).toBe("# E agora?\n");
	});

	it("turns a 500 from GitHub into a tool error that names it, and writes nothing", async () => {
		github.addFile(PATH, NOTE);
		github.failWritesWith = 500;

		const result = await editNote(PATH, "Usar Cloudflare.", "Outro.");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("500");
		expect(toolText(result)).not.toContain(TEST_GITHUB_TOKEN);
		expect(github.file(PATH)).toBe(NOTE);
	});

	it("says GITHUB_TOKEN is missing, without calling GitHub", async () => {
		const clientWithoutToken = await connectMcp({ era, env: { ...testEnv, GITHUB_TOKEN: undefined } });

		const result = await clientWithoutToken.callTool({
			name: "edit_note",
			arguments: { path: PATH, old_text: "a", new_text: "b" },
		});

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("GITHUB_TOKEN");
		expect(github.requests).toHaveLength(0);
		await clientWithoutToken.close();
	});

	it("tells clients it can destroy what's there, and only in the notes", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();

		expect(tools.find((tool) => tool.name === "edit_note")?.annotations).toEqual({
			readOnlyHint: false,
			destructiveHint: true,
			openWorldHint: false,
		});
	});
});
