/**
 * The latency measurements (spec §11.2), on the live server. Each run times a search and a write, then
 * how long search takes to show the idea it wrote, and to drop it once it's deleted. The ideas are
 * marked as a measurement's (marker.ts), and the script deletes every one it wrote, even when a run
 * fails or Ctrl+C stops it.
 */
import type { Client } from "@modelcontextprotocol/client";
import { ideaText, ideaTitle, isMeasurementIdea, isUntouchedMeasurementIdea } from "./marker.ts";
import { percentile } from "./percentiles.ts";
import { callTool, listNotes, messageOf, savedPath, searchPaths } from "./tools.ts";

/** How long the script waits between a search's answer and its next search (spec §11.2). */
const WAIT_MS = 3_000;

/** How long it waits for search to show or drop an idea before it gives the run up. */
const LIMIT_MS = 15 * 60_000;

/**
 * How many notes those searches ask for: search_notes' most (spec §3), so the idea counts as shown
 * even when other notes come closer, and as dropped only when it's out of all ten.
 */
const POLL_LIMIT = 10;

/**
 * How long a run takes, in minutes, for the warning before the runs. On 2026-12-23 a run took about 4
 * at the median and about 6 at most (spec §11.2); in PR 3's test it would have taken about 10, with up
 * to 4 until the idea showed and about 6 until it was gone (spec §3). The warning gives the whole range: it says how long to keep
 * the computer awake, and erring short is worse.
 */
const RUN_MINUTES = { least: 4, most: 10 };

/** What runMeasure needs. The clock, the waits and Ctrl+C come from outside, so tests can replace them. */
export interface MeasureOptions {
	client: Client;
	/** How many runs: 10 for spec §11.2. */
	runs: number;
	/** The measurement's id, new each time: it's in every title and text the runs write. */
	runId: string;
	/** The time in milliseconds, from a clock that only goes forward. */
	now: () => number;
	/** Waits `ms` milliseconds, or rejects as soon as `signal` aborts. */
	sleep: (ms: number, signal: AbortSignal) => Promise<void>;
	/** Aborts when Ctrl+C stops the measurement. */
	signal: AbortSignal;
	/** Shows a line of progress. */
	log: (line: string) => void;
	/**
	 * The ideas saved and not deleted yet, kept up to date while it runs, so the terminal can name them
	 * if it has to quit at once.
	 */
	pending: Set<string>;
}

/** One run's times, in milliseconds, as far as it got. */
export interface RunResult {
	run: number;
	/** search_notes' response time. */
	searchMs?: number;
	/** save_idea's response time. */
	writeMs?: number;
	/** From save_idea's answer to the answer of the first search that shows the idea. */
	searchableMs?: number;
	/** From delete_note's answer to the answer of the first search that no longer shows it. */
	goneMs?: number;
	/** Why the run stopped before its last time, if it did. */
	failure?: string;
}

/** What a measurement found. */
export interface MeasureReport {
	runs: RunResult[];
	/** Measurement ideas still in the notes at the end, because deleting them failed. */
	leftovers: string[];
	/** Whether Ctrl+C stopped it. */
	interrupted: boolean;
}

/**
 * Runs the measurement and gives each run's times. The runs go one at a time, and each deletes its
 * idea before the next one starts, so the notes hold one at a time, unless a delete fails. Before the
 * first run it deletes the ideas an earlier measurement left, and it throws when it can't. After the
 * last run, or Ctrl+C, it looks again, and reports any it couldn't delete.
 */
export async function runMeasure(options: MeasureOptions): Promise<MeasureReport> {
	const { client, runs, signal, log, pending } = options;
	// The client checks each result against search_notes' outputSchema only once it has the tools (ADR 013).
	await client.listTools();

	let left: string[];
	try {
		left = await cleanUp(client, log, pending);
	} catch (error) {
		throw new Error(`Couldn't clean up before measuring: ${messageOf(error)}`);
	}
	if (left.length > 0) {
		throw new Error(`Couldn't clean up before measuring, at ${left.join(", ")}: the lines above say why.`);
	}

	const results: RunResult[] = [];
	for (let n = 1; n <= runs && !signal.aborted; n++) {
		results.push(await measureRun(options, n));
	}

	let leftovers: string[];
	try {
		leftovers = await cleanUp(client, log, pending);
	} catch (error) {
		log(`Couldn't look in ideias/ for measurement ideas left behind: ${messageOf(error)}`);
		leftovers = [...pending];
	}
	return { runs: results, leftovers, interrupted: signal.aborted };
}

/** How long `runs` runs take, for the warning before they start: "40 minutes to about 1h40" for 10. */
export function expectedDuration(runs: number): string {
	return `${inMinutesOrHours(runs * RUN_MINUTES.least)} to about ${inMinutesOrHours(runs * RUN_MINUTES.most)}`;
}

/**
 * The spec §11.2 table: for each metric, in the spec's order, how many runs measured it, then p50, p90
 * and the maximum. Search and Write take seconds at most, so they're in whole milliseconds; the waits
 * for search take minutes, so they're in seconds with one decimal.
 */
export function formatTimes(runs: readonly RunResult[]): string {
	const lines = ["| Metric | Runs | p50 | p90 | Max |", "|---|---|---|---|---|"];
	for (const { name, time, show } of METRICS) {
		const times = runs.map(time).filter((ms) => ms !== undefined);
		const cell = (p: number): string => {
			const ms = percentile(times, p);
			return ms === undefined ? "—" : show(ms);
		};
		lines.push(`| ${name} | ${times.length} | ${cell(50)} | ${cell(90)} | ${cell(100)} |`);
	}
	return lines.join("\n");
}

/** spec §11.2's metrics, in its order: each run's time for it, and how that time is shown. */
const METRICS: { name: string; time: (run: RunResult) => number | undefined; show: (ms: number) => string }[] = [
	{ name: "Write", time: (run) => run.writeMs, show: inMs },
	{ name: "Write to searchable", time: (run) => run.searchableMs, show: inSeconds },
	{ name: "Delete to gone from search", time: (run) => run.goneMs, show: inSeconds },
	{ name: "Search", time: (run) => run.searchMs, show: inMs },
];

/**
 * Run `n`: search, write, wait until search shows the idea, delete it, wait until search drops it. A
 * failure or Ctrl+C stops the run where it is, with the times it got, and the idea is deleted. It logs
 * only between the timed steps: in the classic Windows console, a click pauses output, and a pause
 * inside a timed step would count as time.
 */
async function measureRun(options: MeasureOptions, n: number): Promise<RunResult> {
	const { client, runs, runId, now, signal, log, pending } = options;
	const label = `Run ${n}/${runs}`;
	const text = ideaText(runId, n);
	const result: RunResult = { run: n };
	/** The idea's path, from the moment it's saved until this run has tried to delete it. */
	let toDelete: string | undefined;
	log(`${label}: saving an idea, then waiting for search to show it…`);
	try {
		// 1. Search: how long search_notes takes to answer.
		let start = now();
		await labeled("search_notes", searchPaths(client, text, undefined, signal));
		const searchMs = now() - start;
		result.searchMs = searchMs;

		// 2. Write: how long save_idea takes. Nothing is written after Ctrl+C, and the save gets no signal:
		// once it's sent, only its answer says which idea there is to delete.
		signal.throwIfAborted();
		start = now();
		const answer = await labeled(
			"save_idea",
			callTool(client, "save_idea", { title: ideaTitle(runId, n), content: text }),
		);
		const savedAt = now();
		const writeMs = savedAt - start;
		result.writeMs = writeMs;
		const path = savedPath(answer);
		if (path === undefined) {
			throw new Error(`save_idea answered without a path: ${answer}`);
		}
		toDelete = path;
		pending.add(path);

		// 3. Write to searchable.
		const searchableMs = await untilSearch(options, text, path, "shows", savedAt);
		result.searchableMs = searchableMs;
		log(`${label}: search ${inMs(searchMs)}, write ${inMs(writeMs)}, in search after ${inSeconds(searchableMs)}. Deleting ${path}, then waiting for search to drop it…`);

		// 4. Delete to gone from search. The delete gets no signal either, so Ctrl+C can't cut it short.
		// The run doesn't try it again: if it fails, the idea is left for the cleanup after the last run.
		toDelete = undefined;
		await labeled("delete_note", callTool(client, "delete_note", { path }));
		const deletedAt = now();
		pending.delete(path);
		const goneMs = await untilSearch(options, text, path, "drops", deletedAt);
		result.goneMs = goneMs;
		log(`${label}: out of search after ${inSeconds(goneMs)}.`);
	} catch (error) {
		// After Ctrl+C, whatever it cut short fails with its own message, which isn't the reason.
		result.failure = signal.aborted ? "interrupted" : messageOf(error);
		log(`${label} failed: ${result.failure}`);
		if (toDelete !== undefined) {
			await deleteIdea(client, toDelete, log, pending, label);
		}
	}
	return result;
}

/**
 * Searches for `text` until the results show `path` (`until` "shows") or stop showing it ("drops"),
 * waiting 3 s between an answer and the next search. Gives the time from `since` to the answer of the
 * search that saw the change, or gives the run up once 15 minutes have passed without it.
 */
async function untilSearch(options: MeasureOptions, text: string, path: string, until: "shows" | "drops", since: number): Promise<number> {
	const { client, now, sleep, signal } = options;
	while (true) {
		const paths = await labeled("search_notes", searchPaths(client, text, POLL_LIMIT, signal));
		const elapsed = now() - since;
		if (paths.includes(path) === (until === "shows")) {
			return elapsed;
		}
		if (elapsed >= LIMIT_MS) {
			const minutes = LIMIT_MS / 60_000;
			throw new Error(until === "shows" ? `not in search ${minutes} min after save_idea` : `still in search ${minutes} min after delete_note`);
		}
		await sleep(WAIT_MS, signal);
	}
}

/**
 * Deletes every measurement idea in the notes that's just as measure.ts wrote it, and gives the paths
 * it couldn't check or delete. Deleting goes by more than a name: it reads each note named as a
 * measurement idea, and keeps any whose text isn't exactly what save_idea wrote for it
 * (isUntouchedMeasurementIdea). Throws when it can't list the notes.
 */
async function cleanUp(client: Client, log: (line: string) => void, pending: Set<string>): Promise<string[]> {
	const left: string[] = [];
	for (const path of (await listNotes(client, "ideias/")).filter(isMeasurementIdea)) {
		let text: string;
		try {
			text = await callTool(client, "read_note", { path });
		} catch (error) {
			left.push(path);
			log(`Cleanup: couldn't read ${path} to check it: ${messageOf(error)}`);
			continue;
		}
		if (!isUntouchedMeasurementIdea(path, text)) {
			log(`Cleanup: kept ${path}. It's named as a measurement idea, but its text isn't what measure.ts wrote.`);
			continue;
		}
		if (!(await deleteIdea(client, path, log, pending, "Cleanup"))) {
			left.push(path);
		}
	}
	return left;
}

/** Deletes the idea at `path`, without the signal, so it goes after Ctrl+C too. Gives whether it did. */
async function deleteIdea(client: Client, path: string, log: (line: string) => void, pending: Set<string>, label: string): Promise<boolean> {
	try {
		await callTool(client, "delete_note", { path });
		pending.delete(path);
		log(`${label}: deleted ${path}.`);
		return true;
	} catch (error) {
		log(`${label}: couldn't delete ${path}: ${messageOf(error)}`);
		return false;
	}
}

/** Waits for `call`, a call to `tool`, and puts the tool's name in front of its error, to say which step failed. */
async function labeled<T>(tool: string, call: Promise<T>): Promise<T> {
	try {
		return await call;
	} catch (error) {
		throw new Error(`${tool} failed: ${messageOf(error)}`);
	}
}

/** A response time, for Search and Write, in whole milliseconds. */
function inMs(ms: number): string {
	return `${Math.round(ms)} ms`;
}

/** Whole minutes as "40 minutes" under an hour, and as "1h40" from an hour on. */
function inMinutesOrHours(minutes: number): string {
	if (minutes < 60) {
		return `${minutes} minutes`;
	}
	return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
}

/** A wait for search, which takes minutes, in seconds with one decimal. */
function inSeconds(ms: number): string {
	return `${(ms / 1000).toFixed(1)} s`;
}
