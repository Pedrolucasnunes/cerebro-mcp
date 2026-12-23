// Runs the golden set through search_notes on the live server, and prints recall@5 and MRR, overall
// and per kind, followed by the questions that missed (spec §11.1).
//
//   node scripts/eval.ts https://<worker-name>.<your-subdomain>.workers.dev
//
// - The token comes from the CEREBRO_MCP_TOKEN environment variable, never from an argument or a
//   file (spec §8).
// - The golden set is private: ~/.config/cerebro/golden.jsonl, outside the repo. Only the table of
//   numbers goes anywhere else; the misses that follow it stay on this terminal.
// - Run it before measure.ts, or after it has finished: it refuses to run while a measurement idea is
//   in the notes or in search.
// - Node 24 runs this TypeScript as it is, by stripping the types (ADR 014).

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { connectOrExplain, remindToCloseWindow, tokenFromEnvironment } from "./lib/cli.ts";
import { type CaseResult, formatSummary, runEval, summarize } from "./lib/eval.ts";
import { type GoldenCase, GoldenError, parseGolden } from "./lib/golden.ts";
import { workerOrigin } from "./lib/origin.ts";
import { messageOf } from "./lib/tools.ts";

/** Where the golden set lives: outside the repo, because its questions are my own (spec §11.1). */
const GOLDEN = join(homedir(), ".config", "cerebro", "golden.jsonl");

// The exit code is set, not passed to process.exit(): on Windows, exiting while fetch still holds a
// connection open can crash Node, so the script ends on its own once main() is done.
process.exitCode = await main(process.argv.slice(2));

/** Runs the eval against the Worker at the address in `args`. Gives the exit code: 0 once it ran. */
async function main(args: string[]): Promise<number> {
	// 1. The Worker's address, and the token.
	const origin = args.length === 1 ? workerOrigin(args[0]) : undefined;
	if (origin === undefined) {
		console.log("Usage: node scripts/eval.ts https://<worker-name>.<your-subdomain>.workers.dev");
		console.log("(http:// only for a local `npx wrangler dev`, at http://localhost:8787)");
		return 1;
	}
	const token = tokenFromEnvironment();
	if (token === undefined) {
		return 1;
	}

	// 2. The golden set.
	let cases: GoldenCase[];
	try {
		cases = parseGolden(await readFile(GOLDEN, "utf8"));
	} catch (error) {
		if (error instanceof GoldenError) {
			console.log(`${GOLDEN}: ${error.message}`);
			return 1;
		}
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			console.log(`There's no golden set at ${GOLDEN}. Spec §11.1 says what goes in it.`);
			return 1;
		}
		throw error;
	}

	// 3. The searches, one case at a time.
	const client = await connectOrExplain(origin, token, "cerebro-eval");
	if (client === undefined) {
		return 1;
	}
	let results: CaseResult[];
	try {
		console.log(`Running ${cases.length} cases through search_notes at ${origin}…`);
		results = await runEval(client, cases);
	} catch (error) {
		console.log(messageOf(error));
		return 1;
	} finally {
		await client.close();
	}

	// 4. The numbers, which can go in spec §11.1, and then the misses, which can't.
	console.log("");
	console.log(formatSummary(summarize(results)));
	console.log("");
	printMisses(results);
	remindToCloseWindow();
	return 0;
}

/**
 * The cases that missed, with their questions, the notes they expected and the ones that came back.
 * They're for this terminal only: the questions are private (spec §11.1).
 */
function printMisses(results: readonly CaseResult[]): void {
	const misses = results.filter((result) => !result.hit);
	if (misses.length === 0) {
		console.log("No misses.");
		return;
	}
	console.log("Misses. Private from here on: these are your own questions. Keep them out of the repo, the PR and any log.");
	for (const { golden, paths } of misses) {
		console.log(`- Line ${golden.line} (${golden.kind}): ${golden.query}`);
		console.log(`  expected: ${golden.expected.join(", ")}`);
		console.log(`  got: ${paths.length > 0 ? paths.join(", ") : "nothing"}`);
	}
}
