// Shows the CPU time and the duration of each request the live Worker gets while this runs, from
// `wrangler tail`, and ends with tables of them: which kinds of request go over 10 ms of CPU, and which
// last over 60 seconds (spec §10, ADR 016).
//
//   node scripts/tail.ts [worker-name]
//
// - Without a name, it watches the Worker in wrangler.jsonc. With one, it watches that Worker instead,
//   such as one deployed for a test.
// - Wrangler finds the account in wrangler.jsonc, and uses your `wrangler login`. This sends no request
//   to the Worker.
// - An event in the tail also has the request's other headers and the client's IP address. This keeps
//   only the fields in TailedRequest (scripts/lib/tail.ts), and only in memory: closing the window
//   loses them.
// - It sees only the requests that end while it runs. Ctrl+C ends it and prints the tables.
// - Node 24 runs this TypeScript as it is, by stripping the types (ADR 014).

import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { TailReader, formatReport } from "./lib/tail.ts";

// Wrangler from this repo's node_modules, run by this same Node in this repo's folder, where it finds
// wrangler.jsonc: the same way as setup.mjs.
const wranglerBin = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

/** How long wrangler has to end after Ctrl+C. After that, the tables come without waiting for it. */
const END_WAIT_MS = 5_000;

// The exit code is set, not passed to process.exit(), which can cut off what is still being printed: the
// tables come last.
process.exitCode = await main(process.argv.slice(2));

/** Watches the tail until Ctrl+C. Gives the exit code: 0 when wrangler was still up by then and every token came hidden. */
async function main(args: string[]): Promise<number> {
	// 1. Which Worker, and what to know before the first request.
	const parsed = parseArguments(args);
	if (parsed === undefined) {
		console.log("Usage: node scripts/tail.ts [worker-name]");
		console.log("(without a name, it watches the Worker in wrangler.jsonc)");
		return 1;
	}
	const { worker } = parsed;
	console.log(`Watching the requests of ${worker ?? "the Worker in wrangler.jsonc"} with \`wrangler tail\`. It doesn't say when it has connected, so wait about 10 seconds before the first one.`);
	console.log("- A request shows when it ends, so a stream shows only once it closes.");
	console.log("- Keep the computer awake and this window open: what it saw is only in memory.");
	console.log("- Ctrl+C ends it and prints the tables.");
	console.log("");

	// 2. Wrangler's output, read as it comes. What it says on stderr, like a lost connection, goes to the screen.
	const reader = new TailReader();
	const tail = spawn(process.execPath, [wranglerBin, "tail", ...(worker === undefined ? [] : [worker]), "--format", "json"], {
		cwd: repoRoot,
		// Wrangler also writes a log of its own to disk. The events don't go in it, and this turns it off anyway.
		env: { ...process.env, WRANGLER_WRITE_LOGS: "false" },
		stdio: ["ignore", "pipe", "inherit"],
	});
	tail.stdout.setEncoding("utf8");
	tail.stdout.on("data", (output: string) => {
		for (const line of reader.push(output)) {
			console.log(line);
		}
	});

	// 3. Until Ctrl+C, or until wrangler ends on its own. "close", not "exit": wrangler.js starts another
	// process that writes the events, and "close" waits for the last of them.
	const ended = once(tail, "close").then(() => "wrangler" as const);
	// The listener stays, so a second Ctrl+C can't end this before the tables.
	const interrupted = new Promise<"Ctrl+C">((resolve) => process.on("SIGINT", () => resolve("Ctrl+C")));
	const stoppedBy = await Promise.race([ended, interrupted]);
	console.log("");
	if (stoppedBy === "Ctrl+C") {
		// The terminal sends Ctrl+C to wrangler too, so there's only its end to wait for.
		console.log("Closing the tail. A request that's still open, such as a stream, isn't in the tables.");
		await Promise.race([ended, wait(END_WAIT_MS, undefined, { ref: false })]);
		// Let go of wrangler if it's still there: otherwise, this would wait for it to end before ending.
		tail.stdout.destroy();
		tail.unref();
	} else {
		console.log("wrangler stopped on its own. If it gave a reason, it's above. The tables have only what came before.");
	}

	// 4. The tables.
	console.log("");
	console.log(formatReport(reader.requests));
	const tokenShown = reader.requests.some((request) => request.authorization === "NOT REDACTED");
	return stoppedBy === "Ctrl+C" && !tokenShown ? 0 : 1;
}

/** The Worker's name in `args`, if there's one, or undefined when they aren't right. */
function parseArguments(args: string[]): { worker?: string } | undefined {
	try {
		const { positionals } = parseArgs({ args, allowPositionals: true });
		return positionals.length <= 1 ? { worker: positionals[0] } : undefined;
	} catch {
		// An option: this takes none.
		return undefined;
	}
}
