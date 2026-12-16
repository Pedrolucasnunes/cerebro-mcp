// Indexes every note again, page by page, by calling the Worker's /admin/reindex until it's done
// (spec §5.3). Safe to run again at any time: indexing a note twice changes nothing (NFR3).
//
//   node scripts/reindex.mjs https://<worker-name>.<your-subdomain>.workers.dev
//
// It asks for ADMIN_SECRET at a prompt, so the secret is never in a command or in the shell's
// history. A Node script, like setup.mjs, so it runs the same on Windows and on Linux (ADR 008).

import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";

// The exit code is set, not passed to process.exit(): on Windows, exiting while fetch still holds a
// connection open can crash Node, so the script ends on its own once main() is done.
process.exitCode = await main(process.argv[2]);

/** Reindexes every note through the Worker at `address`. Gives the exit code: 0 when every note was indexed. */
async function main(address) {
	// 1. The Worker's address. Only its origin counts, so a URL with a path, like .../mcp, works too.
	const worker = workerOrigin(address);
	if (worker === undefined) {
		console.log("Usage: node scripts/reindex.mjs https://<worker-name>.<your-subdomain>.workers.dev");
		console.log("(http:// only for a local `npx wrangler dev`, at http://localhost:8787)");
		return 1;
	}

	// 2. The secret, typed or pasted at a prompt. It shows on screen as you paste it.
	const prompt = createInterface({ input: stdin, output: stdout });
	const secret = (await prompt.question("ADMIN_SECRET: ")).trim();
	prompt.close();
	if (!secret) {
		console.log("No ADMIN_SECRET given, so nothing was indexed.");
		return 1;
	}

	// 3. Page after page, until the Worker says there's no next one.
	let cursor = 0;
	let indexed = 0;
	const failed = [];
	while (cursor !== null) {
		let response;
		try {
			response = await fetch(`${worker}/admin/reindex?cursor=${cursor}`, {
				method: "POST",
				headers: { Authorization: `Bearer ${secret}` },
			});
		} catch (error) {
			console.log(`Couldn't reach ${worker}: ${error.cause?.message ?? error.message}`);
			return 1;
		}
		if (response.status === 404) {
			// The Worker answers 404 to a wrong token, as if the route didn't exist (NFR1).
			console.log("The Worker answered 404. Check the URL, and that ADMIN_SECRET is the value you set with");
			console.log("`npx wrangler secret put ADMIN_SECRET`.");
			return 1;
		}
		if (!response.ok) {
			console.log(`The Worker answered ${response.status} at cursor ${cursor}: ${await response.text()}`);
			console.log("Fix that and run this again: it starts over from the first note.");
			return 1;
		}
		const page = await response.json();
		indexed += page.indexed;
		failed.push(...page.failed);
		console.log(`From note ${cursor + 1}: ${page.indexed} indexed${page.failed.length > 0 ? `, ${page.failed.length} failed` : ""}.`);
		cursor = page.next_cursor;
	}

	// 4. The total, and what's left to look at.
	console.log(`Done: ${indexed} notes indexed. Search catches up within a couple of minutes.`);
	if (failed.length > 0) {
		console.log("These failed and stay as they were in search. The Worker's logs, in the Cloudflare dashboard,");
		console.log("show why (index_failed), and running this again retries them:");
		for (const path of failed) {
			console.log(`  ${path}`);
		}
		return 1;
	}
	return 0;
}

/**
 * The origin (scheme, host and port) of the Worker's URL, or undefined when it isn't one this script
 * may send the secret to: https, or http for a Worker running on this computer.
 */
function workerOrigin(address) {
	let url;
	try {
		url = new URL(address);
	} catch {
		return undefined;
	}
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	// Over plain http, anyone on the way could read the secret, so http is only for this computer.
	if (url.protocol === "https:" || (url.protocol === "http:" && local)) {
		return url.origin;
	}
	return undefined;
}
