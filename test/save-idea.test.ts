import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "./helpers/fake-github";
import { ERAS, TEST_GITHUB_TOKEN, connectMcp, fakeNotesRepo, testEnv, toolText } from "./helpers/worker";

// Claude may speak either protocol era, so every behavior is checked with both.
describe.each(ERAS)("save_idea, for a %s client", (era) => {
	let github: FakeGitHub;
	let client: Client | undefined;

	beforeEach(async () => {
		// 16:30 UTC on 25 November is already 01:30 on the 26th in Tokyo, the tests' TIMEZONE.
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-25T16:30:00Z"));
		github = fakeNotesRepo();
		vi.spyOn(globalThis, "fetch").mockImplementation(github.fetch);
		client = await connectMcp({ era });
	});

	afterEach(async () => {
		await client?.close();
		client = undefined;
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	function saveIdea(title: string, content = "Uma ideia para guardar."): Promise<CallToolResult> {
		if (!client) throw new Error("The MCP client didn't connect");
		return client.callTool({ name: "save_idea", arguments: { title, content } });
	}

	it("saves the idea as a new note in ideias/, dated in TIMEZONE, in one commit", async () => {
		const result = await saveIdea("Cérebro MCP no celular", "Ditar ideias e vê-las nas notas.\n");

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe("Saved: ideias/2026-11-26-cerebro-mcp-no-celular.md (commit 0000001). Search catches up within a couple of minutes.");
		expect(github.file("ideias/2026-11-26-cerebro-mcp-no-celular.md")).toBe(
			"# Cérebro MCP no celular\n\nDitar ideias e vê-las nas notas.\n",
		);
		expect(github.commits.map((commit) => commit.message)).toEqual(["save_idea: ideias/2026-11-26-cerebro-mcp-no-celular.md"]);
	});

	it("writes to NOTES_REPO, with one GitHub call when the name is free", async () => {
		await saveIdea("Cérebro MCP");

		expect(github.requests).toHaveLength(1);
		const [request] = github.requests;
		expect(request?.method).toBe("PUT");
		expect(new URL(request?.url ?? "").pathname).toBe("/repos/test-owner/test-notes/contents/ideias/2026-11-26-cerebro-mcp.md");
	});

	it("never overwrites another idea: it takes the next free suffix", async () => {
		github.addFile("ideias/2026-11-26-cerebro-mcp.md", "# A primeira\n");
		github.addFile("ideias/2026-11-26-cerebro-mcp-2.md", "# A segunda\n");

		const result = await saveIdea("Cérebro MCP");

		expect(toolText(result)).toContain("Saved: ideias/2026-11-26-cerebro-mcp-3.md");
		expect(github.file("ideias/2026-11-26-cerebro-mcp.md")).toBe("# A primeira\n");
		expect(github.file("ideias/2026-11-26-cerebro-mcp-2.md")).toBe("# A segunda\n");
		expect(github.file("ideias/2026-11-26-cerebro-mcp-3.md")).toBe("# Cérebro MCP\n\nUma ideia para guardar.\n");
	});

	it("tries up to -20", async () => {
		github.addFile("ideias/2026-11-26-cerebro-mcp.md");
		for (let suffix = 2; suffix <= 19; suffix++) {
			github.addFile(`ideias/2026-11-26-cerebro-mcp-${suffix}.md`);
		}

		const result = await saveIdea("Cérebro MCP");

		expect(toolText(result)).toContain("Saved: ideias/2026-11-26-cerebro-mcp-20.md");
	});

	it("gives up after -20, and writes nothing", async () => {
		github.addFile("ideias/2026-11-26-cerebro-mcp.md");
		for (let suffix = 2; suffix <= 20; suffix++) {
			github.addFile(`ideias/2026-11-26-cerebro-mcp-${suffix}.md`);
		}

		const result = await saveIdea("Cérebro MCP");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("ideias/2026-11-26-cerebro-mcp");
		expect(github.commits).toHaveLength(0);
	});

	it("names an idea whose title has no letters or digits sem-titulo", async () => {
		const result = await saveIdea("!!!");

		expect(toolText(result)).toContain("Saved: ideias/2026-11-26-sem-titulo.md");
	});

	// The path comes from the slug, which keeps only a-z, 0-9 and "-" (spec §3): no title leads out of ideias/.
	it("keeps the idea in ideias/ whatever its title, even one shaped like a path", async () => {
		const result = await saveIdea("../.github/workflows/deploy.yml");

		expect(toolText(result)).toContain("Saved: ideias/2026-11-26-github-workflows-deploy-yml.md");
	});

	it("keeps the title's heading on one line", async () => {
		await saveIdea("Linha um\nlinha dois");

		expect(github.file("ideias/2026-11-26-linha-um-linha-dois.md")).toBe("# Linha um linha dois\n\nUma ideia para guardar.\n");
	});

	// GitHub's docs warn that writes at the same moment conflict: the one that loses gets an error, usually 409.
	it.each([409, 500])("turns a %i from GitHub into a tool error that names it, and saves nothing", async (status) => {
		github.failWith = status;

		const result = await saveIdea("Cérebro MCP");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain(String(status));
		expect(toolText(result)).not.toContain(TEST_GITHUB_TOKEN);
		expect(github.commits).toHaveLength(0);
	});

	// GitHub answers 422 for other problems too: only a file that's really there means "next name".
	it("turns a 422 with no file at the path into a tool error, instead of trying the next name", async () => {
		github.failWritesWith = 422;

		const result = await saveIdea("Cérebro MCP");

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("422");
		// A request GitHub finds invalid stays invalid: "try again" would be the wrong advice.
		expect(toolText(result)).toContain("trying again won't help");
		expect(github.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
	});

	it("says GITHUB_TOKEN is missing, without calling GitHub", async () => {
		const clientWithoutToken = await connectMcp({ era, env: { ...testEnv, GITHUB_TOKEN: undefined } });

		const result = await clientWithoutToken.callTool({ name: "save_idea", arguments: { title: "Ideia", content: "Texto." } });

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("GITHUB_TOKEN");
		expect(github.requests).toHaveLength(0);
		await clientWithoutToken.close();
	});

	it("tells clients it creates without destroying, and only in the notes", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();

		expect(tools.find((tool) => tool.name === "save_idea")?.annotations).toEqual({
			readOnlyHint: false,
			destructiveHint: false,
			openWorldHint: false,
		});
	});
});
