import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "../scripts/lib/connect.ts";
import { MEASUREMENT_SENTENCE, MEASUREMENT_SLUG, MEASUREMENT_TITLE, ideaNote, ideaText, ideaTitle, isMeasurementIdea } from "../scripts/lib/marker.ts";
import { type MeasureReport, type RunResult, expectedDuration, formatTimes, runMeasure } from "../scripts/lib/measure.ts";
import { savedPath } from "../scripts/lib/tools.ts";
import type { Env } from "../src/env";
import { FakeAi, QUERY_VECTOR } from "./helpers/fake-ai";
import type { FakeGitHub } from "./helpers/fake-github";
import { FakeVectorize } from "./helpers/fake-vectorize";
import { delivery, pushPayload } from "./helpers/webhook";
import { TEST_MCP_TOKEN, envWithIndex, fakeNotesRepo, fetchWorker, fetchWorkerWithBackground, toolText } from "./helpers/worker";

/** The measurement's id, 6 hex digits: measure.ts puts it in every title and text it writes. */
const RUN_ID = "c3a9f2";

/** How long each request to the Worker takes on the fake clock. */
const REQUEST_MS = 100;

describe("runMeasure", () => {
	let github: FakeGitHub;
	let ai: FakeAi;
	let vectorize: FakeVectorize;
	let env: Env;
	let client: Client | undefined;
	/** Ctrl+C, for the script. */
	let controller: AbortController;
	/** The ideas saved and not deleted yet, as the script keeps them. */
	let pending: Set<string>;
	/** The fake clock, in milliseconds: each request to the Worker moves it REQUEST_MS, and each wait what it waits. */
	let clock: number;
	/** How many of the script's waits pass before GitHub's push for the latest commits reaches the Worker. */
	let waitsBeforePush: number;
	/** When set, how long each wait takes, instead of what the script asks for. */
	let waitTakes: number | undefined;
	/** Runs at the start of each wait: a test uses it to act at that moment. */
	let onWait: (() => void) | undefined;
	/** How many of github.commits have reached the Worker in a push. */
	let pushed: number;
	/** The waits since the first commit that hasn't. */
	let waitsSinceCommit: number;

	beforeEach(async () => {
		github = fakeNotesRepo();
		github.addFile("notas/outra.md", "# Outra\n\nUma nota de verdade.\n");
		vi.spyOn(globalThis, "fetch").mockImplementation(github.fetch);
		ai = new FakeAi();
		// The idea's text and the searches for it all hold the id, so they embed alike, and the idea
		// comes first in a search once it's in the index.
		ai.embedAs(RUN_ID, QUERY_VECTOR);
		vectorize = new FakeVectorize();
		env = envWithIndex(ai, vectorize);
		controller = new AbortController();
		pending = new Set();
		clock = 0;
		waitsBeforePush = 2;
		waitTakes = undefined;
		onWait = undefined;
		pushed = 0;
		waitsSinceCommit = 0;
		// The script's own connection, with the Worker in-process instead of on the network.
		client = await connect("https://cerebro.test", TEST_MCP_TOKEN, "cerebro-measure", async (url, init) => {
			const response = await fetchWorker(String(url), init, env);
			clock += REQUEST_MS;
			return response;
		});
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

	/**
	 * The script's wait, on the fake clock. The index lags behind the notes (spec §3): GitHub's push
	 * for the commits made so far reaches the Worker during the `waitsBeforePush`-th wait after them.
	 */
	async function sleep(ms: number, signal: AbortSignal): Promise<void> {
		onWait?.();
		signal.throwIfAborted();
		clock += waitTakes ?? ms;
		if (github.commits.length > pushed) {
			waitsSinceCommit += 1;
			if (waitsSinceCommit >= waitsBeforePush) {
				await pushNewCommits();
			}
		}
	}

	/** Delivers GitHub's push webhook for the commits the Worker hasn't had one for, and waits for the indexing. */
	async function pushNewCommits(): Promise<void> {
		const commits = github.commits.slice(pushed);
		pushed = github.commits.length;
		waitsSinceCommit = 0;
		const payload = pushPayload(commits.map(({ message, path }) => (message.startsWith("delete_note:") ? { removed: [path] } : { added: [path] })));
		const { background } = await fetchWorkerWithBackground("/github-webhook", await delivery("push", payload), env);
		await background;
	}

	function measure(runs: number): Promise<MeasureReport> {
		return runMeasure({ client: connected(), runs, runId: RUN_ID, now: () => clock, sleep, signal: controller.signal, log: () => {}, pending });
	}

	/** The message of each commit the Worker made, in order. */
	function commitsMade(): string[] {
		return github.commits.map(({ message }) => message);
	}

	/** The path of each commit the Worker made, in order. */
	function pathsCommitted(): string[] {
		return github.commits.map(({ path }) => path);
	}

	function searchesMade(): number {
		return vectorize.calls.filter((call) => call.method === "query").length;
	}

	/**
	 * Watches the tool calls, and gives a function that returns the path of each read_note call. The
	 * cleanup after the runs reads a note before deleting it, while a run deletes its idea without reading
	 * it. So when nothing was read, the run deleted its idea itself, even where the commits look the same.
	 */
	function watchReads(): () => unknown[] {
		const callTool = vi.spyOn(connected(), "callTool");
		return () => callTool.mock.calls.filter(([params]) => params.name === "read_note").map(([params]) => params.arguments?.path);
	}

	// The MCP client checks a result against search_notes' outputSchema only once it has the tools (ADR 013).
	it("lists the tools first, then searches for the run's text: once to time it, then every 3 s for up to ten notes", async () => {
		const listTools = vi.spyOn(connected(), "listTools");
		const callTool = vi.spyOn(connected(), "callTool");

		await measure(1);

		expect(listTools).toHaveBeenCalled();
		expect(listTools.mock.invocationCallOrder[0]).toBeLessThan(callTool.mock.invocationCallOrder[0] ?? 0);
		const searches = callTool.mock.calls.filter(([params]) => params.name === "search_notes").map(([params]) => params.arguments);
		const text = ideaText(RUN_ID, 1);
		// Three searches until search shows the idea, and three until it drops it.
		expect(searches).toEqual([{ query: text }, ...Array.from({ length: 6 }, () => ({ query: text, limit: 10 }))]);
	});

	it("times each run: search and write, then from each answer until search shows the idea, and until it drops it", async () => {
		const report = await measure(2);

		// After the write and after the delete alike: the search right after the answer and the one after
		// the first wait miss the change, the push arrives during the second wait, and the third search
		// sees it. That's 3 searches of 100 ms and 2 waits of 3 s.
		const times = { searchMs: 100, writeMs: 100, searchableMs: 6300, goneMs: 6300 };
		expect(report).toEqual({ runs: [{ run: 1, ...times }, { run: 2, ...times }], leftovers: [], interrupted: false });
	});

	it("writes one idea per run, named and worded as a measurement's, and deletes it before the next run", async () => {
		const callTool = vi.spyOn(connected(), "callTool");

		await measure(2);

		const [first = "", , second = ""] = pathsCommitted();
		expect(commitsMade()).toEqual([`save_idea: ${first}`, `delete_note: ${first}`, `save_idea: ${second}`, `delete_note: ${second}`]);
		const saves = callTool.mock.calls.filter(([params]) => params.name === "save_idea").map(([params]) => params.arguments);
		expect(saves).toEqual([
			{ title: `${MEASUREMENT_TITLE} ${RUN_ID} rodada 1`, content: ideaText(RUN_ID, 1) },
			{ title: `${MEASUREMENT_TITLE} ${RUN_ID} rodada 2`, content: ideaText(RUN_ID, 2) },
		]);
		// What the eval goes by (spec §11.2).
		expect([isMeasurementIdea(first), isMeasurementIdea(second)]).toEqual([true, true]);
		expect(pending.size).toBe(0);
	});

	// Nothing tries again (CLAUDE.md, rule 6): the run fails, and its idea goes.
	it("fails a run whose search fails, deletes its idea, and goes on to the next", async () => {
		// The search that times run 1 works; the ones after its write fail.
		ai.failWhen = (text) => text === ideaText(RUN_ID, 1) && github.commits.length > 0;

		const report = await measure(2);

		expect(report.runs).toEqual([
			{ run: 1, searchMs: 100, writeMs: 100, failure: expect.stringMatching(/^search_notes failed: Couldn't search: Workers AI/) },
			{ run: 2, searchMs: 100, writeMs: 100, searchableMs: 6300, goneMs: 6300 },
		]);
		const [first = "", , second = ""] = pathsCommitted();
		expect(commitsMade()).toEqual([`save_idea: ${first}`, `delete_note: ${first}`, `save_idea: ${second}`, `delete_note: ${second}`]);
		expect(report.leftovers).toEqual([]);
	});

	it("gives a run up when search hasn't shown its idea 15 minutes after the write, and deletes it", async () => {
		// GitHub's push never comes, and each wait takes 5 minutes, so the test makes few searches.
		waitsBeforePush = Infinity;
		waitTakes = 5 * 60_000;
		const notesRead = watchReads();

		const report = await measure(1);

		expect(report.runs).toEqual([{ run: 1, searchMs: 100, writeMs: 100, failure: "not in search 15 min after save_idea" }]);
		// The search that times the run, then one right after the write and one 5, 10 and 15 minutes
		// later: it waits the whole 15 minutes, and no longer.
		expect(searchesMade()).toBe(5);
		const [path = ""] = pathsCommitted();
		expect(commitsMade()).toEqual([`save_idea: ${path}`, `delete_note: ${path}`]);
		// The run deleted its idea itself, not the cleanup after the runs.
		expect(notesRead()).toEqual([]);
	});

	it("gives a run up when search still shows its idea 15 minutes after the delete", async () => {
		onWait = () => {
			// Once the idea is deleted, the push for its delete never comes, and each wait takes 5 minutes.
			if (github.commits.length === 2) {
				waitsBeforePush = Infinity;
				waitTakes = 5 * 60_000;
			}
		};
		const notesRead = watchReads();

		const report = await measure(1);

		expect(report.runs).toEqual([{ run: 1, searchMs: 100, writeMs: 100, searchableMs: 6300, failure: "still in search 15 min after delete_note" }]);
		// The idea is out of the notes: only search lags behind.
		expect(report.leftovers).toEqual([]);
		// The run deleted its idea itself, not the cleanup after the runs.
		expect(notesRead()).toEqual([]);
	});

	it("stops at Ctrl+C during a wait, after deleting the idea it wrote", async () => {
		onWait = () => controller.abort();
		const notesRead = watchReads();

		const report = await measure(3);

		expect(report).toEqual({ runs: [{ run: 1, searchMs: 100, writeMs: 100, failure: "interrupted" }], leftovers: [], interrupted: true });
		const [path = ""] = pathsCommitted();
		expect(commitsMade()).toEqual([`save_idea: ${path}`, `delete_note: ${path}`]);
		expect(pending.size).toBe(0);
		// The run deleted its idea itself, not the cleanup after the runs.
		expect(notesRead()).toEqual([]);
	});

	// The save gets no signal, so its answer always says which idea there is to delete.
	it("deletes the idea when Ctrl+C comes during its save", async () => {
		github.beforeWrite = () => controller.abort();
		const notesRead = watchReads();

		const report = await measure(3);

		expect(report).toEqual({ runs: [{ run: 1, searchMs: 100, writeMs: 100, failure: "interrupted" }], leftovers: [], interrupted: true });
		const [path = ""] = pathsCommitted();
		expect(commitsMade()).toEqual([`save_idea: ${path}`, `delete_note: ${path}`]);
		expect(pending.size).toBe(0);
		// The run deleted its idea itself, not the cleanup after the runs.
		expect(notesRead()).toEqual([]);
	});

	it("deletes the idea just once when Ctrl+C comes during its delete", async () => {
		// The first write is the save, and the second the delete.
		github.beforeWrite = () => {
			if (github.commits.length === 1) controller.abort();
		};

		const report = await measure(3);

		expect(report).toEqual({ runs: [{ run: 1, searchMs: 100, writeMs: 100, searchableMs: 6300, failure: "interrupted" }], leftovers: [], interrupted: true });
		const [path = ""] = pathsCommitted();
		expect(commitsMade()).toEqual([`save_idea: ${path}`, `delete_note: ${path}`]);
		expect(github.requests.filter((request) => request.method === "DELETE")).toHaveLength(1);
	});

	// After a crash, or a second Ctrl+C, an idea can be left whose path the script never learned.
	it("first deletes the ideas an earlier measurement left, and nothing it didn't write as it is", async () => {
		// An idea of measurement 0b1d2e, which crashed: saved through the Worker, as measure.ts saves one.
		const answer = await connected().callTool({ name: "save_idea", arguments: { title: ideaTitle("0b1d2e", 3), content: ideaText("0b1d2e", 3) } });
		const leftover = savedPath(toolText(answer)) ?? "";
		// One of my ideas, whose title starts the same and which quotes the sentence.
		const mine = `ideias/2026-12-20-${MEASUREMENT_SLUG}-e-o-eval.md`;
		github.addFile(mine, `# ${MEASUREMENT_TITLE} e o eval\n\n${MEASUREMENT_SENTENCE}\n`);
		// A measurement idea I wrote in after it was saved.
		const changed = `ideias/2026-12-20-${MEASUREMENT_SLUG}-0b1d2e-rodada-4.md`;
		github.addFile(changed, `${ideaNote("0b1d2e", 4)}\nO que eu notei nesta rodada.\n`);

		await measure(1);

		expect(commitsMade()[1]).toBe(`delete_note: ${leftover}`);
		expect(github.file(leftover)).toBeUndefined();
		expect(github.file(mine)).toBeDefined();
		expect(github.file(changed)).toBeDefined();
	});

	it("has nothing to delete when the write fails", async () => {
		github.failWritesWith = 500;

		const report = await measure(1);

		expect(report.runs).toEqual([{ run: 1, searchMs: 100, failure: expect.stringMatching(/^save_idea failed: Couldn't save the idea as ideias\//) }]);
		expect(github.requests.filter((request) => request.method === "DELETE")).toEqual([]);
		expect(report.leftovers).toEqual([]);
	});

	it("reports an idea it couldn't delete", async () => {
		// From the first wait on, after the idea is saved, GitHub refuses every write.
		onWait = () => {
			github.failWritesWith = 500;
		};

		const report = await measure(1);

		const [path = ""] = pathsCommitted();
		expect(report.runs).toEqual([
			{ run: 1, searchMs: 100, writeMs: 100, searchableMs: 6300, failure: expect.stringMatching(/^delete_note failed: Couldn't delete ideias\//) },
		]);
		expect(report.leftovers).toEqual([path]);
		expect(github.file(path)).toBeDefined();
		expect([...pending]).toEqual([path]);
	});

	it("writes nothing when it can't look for leftovers first", async () => {
		github.failWith = 500;

		await expect(measure(1)).rejects.toThrow(/^Couldn't clean up before measuring: Couldn't list the notes/);
		expect(github.requests.filter((request) => request.method !== "GET")).toEqual([]);
	});

	it("writes nothing when it can't delete an earlier measurement's idea first", async () => {
		github.addFile(`ideias/2026-12-20-${MEASUREMENT_SLUG}-0b1d2e-rodada-3.md`, ideaNote("0b1d2e", 3));
		github.failWritesWith = 500;

		await expect(measure(1)).rejects.toThrow(/^Couldn't clean up before measuring/);
		expect(github.requests.filter((request) => request.method === "PUT")).toEqual([]);
	});
});

describe("formatTimes", () => {
	// Search and Write take seconds at most, so they're in whole milliseconds; the waits for search take
	// minutes, so they're in seconds with one decimal.
	it("gives spec §11.2's metrics in its order, each with p50, p90 and the maximum of the runs that measured it", () => {
		const runs: RunResult[] = [
			{ run: 1, searchMs: 412.4, writeMs: 734.6, searchableMs: 95_340, goneMs: 160_240 },
			{ run: 2, searchMs: 450.2, writeMs: 801.1, searchableMs: 120_049, goneMs: 158_010 },
			{ run: 3, searchMs: 398, writeMs: 690, failure: "not in search 15 min after save_idea" },
		];

		expect(formatTimes(runs)).toBe(
			[
				"| Metric | Runs | p50 | p90 | Max |",
				"|---|---|---|---|---|",
				"| Write | 3 | 735 ms | 801 ms | 801 ms |",
				"| Write to searchable | 2 | 95.3 s | 120.0 s | 120.0 s |",
				"| Delete to gone from search | 2 | 158.0 s | 160.2 s | 160.2 s |",
				"| Search | 3 | 412 ms | 450 ms | 450 ms |",
			].join("\n"),
		);
	});

	it("shows a dash for a metric no run measured", () => {
		expect(formatTimes([{ run: 1, searchMs: 400, failure: "save_idea failed: GitHub answered 500" }])).toContain("| Write | 0 | — | — | — |");
	});
});

// The warning before the runs says how long to keep the computer awake (spec §11.2).
describe("expectedDuration", () => {
	it("gives 4 to 10 minutes a run, with an hour or more in hours and minutes", () => {
		expect(expectedDuration(10)).toBe("40 minutes to about 1h40");
		expect(expectedDuration(6)).toBe("24 minutes to about 1h00");
		expect(expectedDuration(1)).toBe("4 minutes to about 10 minutes");
	});
});
