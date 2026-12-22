// Measures, on the live server, how long a write and a search take, and how long search takes to show
// a new idea and to drop a deleted one: 10 runs, with p50, p90 and the maximum of each (spec §11.2).
//
//   node scripts/measure.ts https://<worker-name>.<your-subdomain>.workers.dev [--runs N]
//
// - The token comes from the CEREBRO_MCP_TOKEN environment variable, never from an argument or a
//   file (spec §8).
// - Each run saves an idea in ideias/ and deletes it, so 10 runs make 20 commits in the notes repo. It
//   deletes every idea it wrote, even when a run fails or Ctrl+C stops it, and before the first run it
//   deletes any that an earlier measurement left.
// - A run takes about 9 minutes. Don't write to Cérebro meanwhile: two writes at the same moment get
//   409, and a run fails (spec §10).
// - Run eval.ts before this, not while it runs: the eval refuses to run while a measurement idea is
//   in the notes or in search.
// - Node 24 runs this TypeScript as it is, by stripping the types (ADR 014).

import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { connectOrExplain, tokenFromEnvironment } from "./lib/cli.ts";
import { type MeasureReport, formatTimes, runMeasure } from "./lib/measure.ts";
import { workerOrigin } from "./lib/origin.ts";
import { messageOf } from "./lib/tools.ts";

/** Spec §11.2's number of runs: the default, and the most --runs takes. */
const RUNS = 10;

/** About how long a run takes: minutes until search shows the idea, and more until it drops it (spec §3). */
const MINUTES_PER_RUN = 9;

// The exit code is set, not passed to process.exit(): on Windows, exiting while fetch still holds a
// connection open can crash Node, so the script ends on its own once main() is done.
process.exitCode = await main(process.argv.slice(2));

/** Measures the Worker at the address in `args`. Gives the exit code: 0 when every run worked and nothing was left. */
async function main(args: string[]): Promise<number> {
	// 1. The Worker's address, how many runs, and the token.
	const parsed = parseArguments(args);
	if (parsed === undefined) {
		console.log("Usage: node scripts/measure.ts https://<worker-name>.<your-subdomain>.workers.dev [--runs N]");
		console.log(`(--runs from 1 to ${RUNS}, ${RUNS} when left out; http:// only for a local \`npx wrangler dev\`, at http://localhost:8787)`);
		return 1;
	}
	const { origin, runs } = parsed;
	const token = tokenFromEnvironment();
	if (token === undefined) {
		return 1;
	}

	// 2. The connection, then what to know before the runs start.
	const client = await connectOrExplain(origin, token, "cerebro-measure");
	if (client === undefined) {
		return 1;
	}
	console.log(`${runs} ${runs === 1 ? "run" : "runs"}: about ${runs * MINUTES_PER_RUN} minutes. While it runs:`);
	console.log("- Don't write to Cérebro, from the app or with a push from Obsidian: two writes at the same moment get 409, and a run fails.");
	console.log("- Keep the computer awake.");
	console.log("- Ctrl+C stops it and deletes what it wrote. A second Ctrl+C quits at once.");
	console.log("");

	// 3. The runs.
	const stop = new AbortController();
	const pending = new Set<string>();
	process.on("SIGINT", () => {
		if (!stop.signal.aborted) {
			console.log("\nStopping: deleting what this measurement wrote. A second Ctrl+C quits at once.");
			stop.abort();
			return;
		}
		console.log("\nQuitting.");
		if (pending.size > 0) {
			console.log(`Still in the notes: ${[...pending].join(", ")}. Delete them in the app.`);
		}
		console.log("measure.ts deletes any measurement idea left in ideias/ the next time it starts.");
		// Quitting at once is what the second Ctrl+C is for, even with a request still open (see above).
		process.exit(130);
	});
	let report: MeasureReport;
	try {
		report = await runMeasure({
			client,
			runs,
			// 6 random hex digits, new each time, in every title and text the runs write.
			runId: crypto.randomUUID().slice(0, 6),
			now: () => performance.now(),
			sleep: (ms, signal) => wait(ms, undefined, { signal }),
			signal: stop.signal,
			log: (line) => console.log(line),
			pending,
		});
	} catch (error) {
		console.log(messageOf(error));
		return 1;
	} finally {
		await client.close();
	}

	// 4. The table, which can go in spec §11.2, then what went wrong.
	console.log("");
	console.log(formatTimes(report.runs));
	const failed = report.runs.filter((run) => run.failure !== undefined);
	if (failed.length > 0) {
		console.log("");
		console.log("Failed runs:");
		for (const run of failed) {
			console.log(`- Run ${run.run}: ${run.failure}`);
		}
	}
	if (report.leftovers.length > 0) {
		console.log("");
		console.log(`Still in the notes: ${report.leftovers.join(", ")}. Delete them in the app, or run measure.ts again: it deletes them first.`);
	}
	console.log("");
	console.log("Close this cmd window now: the token typed at its prompt stays in its history (F7) until then.");
	return failed.length === 0 && report.leftovers.length === 0 && !report.interrupted ? 0 : 1;
}

/** The Worker's origin and the number of runs in `args`, or undefined when they aren't right. */
function parseArguments(args: string[]): { origin: string; runs: number } | undefined {
	let parsed;
	try {
		parsed = parseArgs({ args, options: { runs: { type: "string" } }, allowPositionals: true });
	} catch {
		// An option it doesn't know, or --runs without a value.
		return undefined;
	}
	const origin = parsed.positionals.length === 1 ? workerOrigin(parsed.positionals[0]) : undefined;
	const runs = parsed.values.runs === undefined ? RUNS : Number(parsed.values.runs);
	if (origin === undefined || !Number.isInteger(runs) || runs < 1 || runs > RUNS) {
		return undefined;
	}
	return { origin, runs };
}
