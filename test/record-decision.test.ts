import type { CallToolResult, Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeGitHub } from "./helpers/fake-github";
import { ERAS, TEST_GITHUB_TOKEN, connectMcp, fakeNotesRepo, testEnv, toolText } from "./helpers/worker";

const LOG_PATH = "decisoes/aprovaoab-mcp.md";
const REASON = "As provas e os gabaritos são públicos na FGV; o que é pago é o diagnóstico.";
/** Today's entry, as it ends a log: dated in the tests' TIMEZONE. */
const OUR_ENTRY = `## 2026-11-26: v1 sem login\n\n${REASON}\n`;
/** A log with one earlier entry. */
const OLD_LOG = "# Decisões: AprovaOAB MCP\n\n## 2026-11-20: plano grátis\n\nPara atrair os primeiros usuários.\n";

// Claude may speak either protocol era, so every behavior is checked with both.
describe.each(ERAS)("record_decision, for a %s client", (era) => {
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

	function recordDecision(args: { project?: string } = {}): Promise<CallToolResult> {
		if (!client) throw new Error("The MCP client didn't connect");
		return client.callTool({
			name: "record_decision",
			arguments: { project: "AprovaOAB MCP", decision: "v1 sem login", reason: REASON, ...args },
		});
	}

	/** Plays another agent that writes the log once, just as our write arrives. */
	function anotherAgentWritesOnce(content: string): void {
		let done = false;
		github.beforeWrite = () => {
			if (!done) {
				done = true;
				github.addFile(LOG_PATH, content);
			}
		};
	}

	it("starts the project's log in decisoes/<project slug>.md, in one commit", async () => {
		const result = await recordDecision();

		expect(result.isError).toBeFalsy();
		expect(toolText(result)).toBe(`Recorded in ${LOG_PATH}. Search catches up within a couple of minutes.`);
		expect(github.file(LOG_PATH)).toBe(`# Decisões: AprovaOAB MCP\n\n${OUR_ENTRY}`);
		expect(github.commits.map((commit) => commit.message)).toEqual([`record_decision: ${LOG_PATH}`]);
	});

	it("appends to the project's log, keeping every earlier entry", async () => {
		github.addFile(LOG_PATH, OLD_LOG);

		await recordDecision();

		expect(github.file(LOG_PATH)).toBe(`${OLD_LOG}\n${OUR_ENTRY}`);
	});

	it("refuses a project name with no letters or digits, without calling GitHub", async () => {
		const result = await recordDecision({ project: "!!!" });

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("letters or digits");
		expect(github.requests).toHaveLength(0);
	});

	// A slug can still be a name Windows reserves: "Aux" would make decisoes/aux.md (spec §3). The new
	// name must stay the same every time, or one project's decisions end up in several logs (ADR 007).
	it.each(["Aux", "COM1", "nul"])("refuses a project whose log Windows can't create (%s), without calling GitHub", async (project) => {
		const result = await recordDecision({ project });

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("choose another name on your own");
		expect(toolText(result)).toContain("use that name every time");
		expect(github.requests).toHaveLength(0);
	});

	// The path comes from the slug, which keeps only a-z, 0-9 and "-" (spec §3): no name leads out of decisoes/.
	it("keeps the log in decisoes/ whatever the project's name, even one shaped like a path", async () => {
		const result = await recordDecision({ project: "../.github/workflows" });

		expect(toolText(result)).toBe("Recorded in decisoes/github-workflows.md. Search catches up within a couple of minutes.");
	});

	// GitHub sends no text for a file over 1 MB: appending to "nothing" would replace the whole log.
	it("says a log over 1 MB is too big to append to, and leaves it as it was", async () => {
		const bigLog = `${OLD_LOG}\n${"a".repeat(1024 * 1024)}\n`;
		github.addFile(LOG_PATH, bigLog);

		const result = await recordDecision();

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("1 MB");
		expect(github.commits).toHaveLength(0);
		expect(github.file(LOG_PATH)).toBe(bigLog);
	});

	// Spec §5.5: appending again to the newer version keeps both changes, so retrying is safe.
	it("retries when the log changed after it was read, and both entries land", async () => {
		github.addFile(LOG_PATH, OLD_LOG);
		const theirs = `${OLD_LOG}\n## 2026-11-26: outra decisão\n\nDe outro agente.\n`;
		anotherAgentWritesOnce(theirs);

		const result = await recordDecision();

		expect(result.isError).toBeFalsy();
		// Read, a write against the old version, read again, write.
		expect(github.statuses).toEqual([200, 409, 200, 200]);
		expect(github.file(LOG_PATH)).toBe(`${theirs}\n${OUR_ENTRY}`);
	});

	it("retries when another agent created the log in between, and both entries land", async () => {
		const theirs = "# Decisões: AprovaOAB MCP\n\n## 2026-11-26: outra decisão\n\nDe outro agente.\n";
		anotherAgentWritesOnce(theirs);

		const result = await recordDecision();

		expect(result.isError).toBeFalsy();
		// No log when read; a create that finds one (422) and the read that confirms it's there; then
		// read again, and write.
		expect(github.statuses).toEqual([404, 422, 200, 200, 200]);
		expect(github.file(LOG_PATH)).toBe(`${theirs}\n${OUR_ENTRY}`);
	});

	it("gives up after 3 retries, and its entry isn't written", async () => {
		github.addFile(LOG_PATH, OLD_LOG);
		let version = 0;
		github.beforeWrite = () => {
			version += 1;
			github.addFile(LOG_PATH, `${OLD_LOG}\nVersão ${version} de outro agente.\n`);
		};

		const result = await recordDecision();

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("or other writes kept reaching GitHub at the same moment");
		// The first try and 3 retries (spec §5.5).
		expect(github.requests.filter((request) => request.method === "PUT")).toHaveLength(4);
		expect(github.file(LOG_PATH)).not.toContain("v1 sem login");
	});

	it("turns a 500 on the read into a tool error that names it, and records nothing", async () => {
		github.addFile(LOG_PATH, OLD_LOG);
		github.failWith = 500;

		const result = await recordDecision();

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("500");
		expect(toolText(result)).not.toContain(TEST_GITHUB_TOKEN);
		expect(github.commits).toHaveLength(0);
	});

	// Only a 409 means the log changed in between: no other error is worth a retry.
	it("turns a 500 on the write into a tool error that names it, without retrying", async () => {
		github.addFile(LOG_PATH, OLD_LOG);
		github.failWritesWith = 500;

		const result = await recordDecision();

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("500");
		expect(github.requests.filter((request) => request.method === "PUT")).toHaveLength(1);
		expect(github.file(LOG_PATH)).toBe(OLD_LOG);
	});

	it("says GITHUB_TOKEN is missing, without calling GitHub", async () => {
		const clientWithoutToken = await connectMcp({ era, env: { ...testEnv, GITHUB_TOKEN: undefined } });

		const result = await clientWithoutToken.callTool({
			name: "record_decision",
			arguments: { project: "AprovaOAB MCP", decision: "v1 sem login", reason: REASON },
		});

		expect(result.isError).toBe(true);
		expect(toolText(result)).toContain("GITHUB_TOKEN");
		expect(github.requests).toHaveLength(0);
		await clientWithoutToken.close();
	});

	it("tells clients it creates without destroying, and only in the notes", async () => {
		if (!client) throw new Error("The MCP client didn't connect");
		const { tools } = await client.listTools();

		expect(tools.find((tool) => tool.name === "record_decision")?.annotations).toEqual({
			readOnlyHint: false,
			destructiveHint: false,
			openWorldHint: false,
		});
	});
});
