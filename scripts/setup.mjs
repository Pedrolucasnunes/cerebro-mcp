// Checks what the deployed Worker still needs, creates the Vectorize index if it's missing, and
// prints the steps only you can do. Safe to run again at any time: it creates the index only once,
// and changes nothing else. If your login can't create the index, it prints how to create it with a
// temporary API token instead (spec §8).
//
//   node scripts/setup.mjs
//
// A Node script instead of a shell one, so it runs the same in PowerShell on Windows and on Linux,
// where CI runs (ADR 008).

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// Wrangler's own reader for wrangler.jsonc (comments and all), so the deployment's values, like the
// index's name, live only in that file.
import { experimental_readRawConfig } from "wrangler";

const { rawConfig } = experimental_readRawConfig({ config: fileURLToPath(new URL("../wrangler.jsonc", import.meta.url)) });
const workerUrl = `https://${rawConfig.name}.<your-subdomain>.workers.dev`;
const indexName = rawConfig.vectorize?.[0]?.index_name;
const notesRepo = rawConfig.vars?.NOTES_REPO;

/** What bge-m3 gives for each text, and how search compares two of them (spec §1, ADR 003). */
const INDEX_DIMENSIONS = 1024;
const INDEX_METRIC = "cosine";

/** 48 random hex characters (192 bits): how to make a token, printed for you to run. */
const GENERATE_TOKEN = `  node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"`;

/** The secrets the Worker reads, and how to set each one. Values are typed at a prompt, never in a command. */
const SECRETS = [
	{
		name: "MCP_TOKEN",
		steps: [
			"Generate 48 random hex characters (192 bits) and keep them in your password manager:",
			GENERATE_TOKEN,
			"Then paste them at the prompt of:",
			"  npx wrangler secret put MCP_TOKEN",
		],
	},
	{
		name: "GITHUB_TOKEN",
		steps: [
			"Make a fine-grained GitHub token: GitHub > Settings > Developer settings > Personal access tokens >",
			"Fine-grained tokens. Give it the notes repo only, the permission Contents: Read and write, and an",
			"expiry date. Paste it at the prompt of:",
			"  npx wrangler secret put GITHUB_TOKEN",
			"When it expires, the tools and the indexing stop. Make another one, set it the same way, and run",
			"scripts/reindex.mjs, to index what was pushed in between.",
		],
	},
	{
		name: "WEBHOOK_SECRET",
		steps: [
			"Generate 48 other random hex characters and keep them in your password manager:",
			GENERATE_TOKEN,
			"Then paste them at the prompt of:",
			"  npx wrangler secret put WEBHOOK_SECRET",
			"The same value goes in the webhook's Secret field on GitHub (this script prints those steps once everything is set).",
		],
	},
	{
		name: "ADMIN_SECRET",
		steps: [
			"Generate 48 other random hex characters and keep them in your password manager:",
			GENERATE_TOKEN,
			"Then paste them at the prompt of:",
			"  npx wrangler secret put ADMIN_SECRET",
			"scripts/reindex.mjs asks for it when it runs.",
		],
	},
];

// Wrangler from this repo's node_modules, run by this same Node, with no shell in between:
// that is what makes the script behave the same on Windows and on Linux.
const wranglerBin = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
// Wrangler looks for wrangler.jsonc (the account, the Worker's name) in the folder it runs in, so it
// runs in this repo's, from wherever the script was started.
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function wrangler(...args) {
	return spawnSync(process.execPath, [wranglerBin, ...args], { encoding: "utf8", cwd: repoRoot });
}

/** What a failed wrangler run said, to show it as is. */
function whatWranglerSaid(run) {
	return (run.stderr || run.stdout || String(run.error ?? "")).trim();
}

/**
 * How to create the index when your login can't (spec §8). In PR 3's manual test, `wrangler login`
 * couldn't create an index, whatever its name, while listing and reading indexes worked; a temporary
 * API token with only Vectorize access created it at once.
 *
 * - They print after any failed create, so they start from the error PR 3's test got, for you to
 *   compare with what wrangler said just above them.
 * - The token is typed at a prompt, never in a command or a file. cmd still keeps what you typed at
 *   `set /p` in the window's history (F7) until the window closes, so step 4 leads with closing it.
 *   If the window stays open, deleting the token in the dashboard makes what's left there useless.
 * - The command runs in this repo's folder, where wrangler finds the account in wrangler.jsonc.
 * - Step 3 uses --json, like this script's own create: without it, wrangler ends by suggesting a
 *   `VECTORIZE` binding, and wrangler.jsonc already binds the index as `VECTORS`.
 * - Each shell's command has a line of its own, so nothing meant for another shell ends up in a
 *   value: in cmd, `set NAME= ;` would set NAME to " ;".
 * - Step 4 takes the token out before this script runs again: wrangler would use it for every step,
 *   and it can't list the Worker's secrets.
 */
function createWithTokenSteps(name) {
	return [
		`If wrangler said "unexpected - Internal server error", your login may not be able to create indexes:`,
		"in this project's test, it failed that way whatever the index's name, while listing and reading worked.",
		"A temporary API token worked:",
		"  1. In the Cloudflare dashboard, create an API token for the account in wrangler.jsonc only, with one",
		"     permission: Account > Vectorize > Edit. By Cloudflare's docs, that's at your profile icon >",
		"     Settings > API credentials > API tokens > Create token > Start from scratch > Start with an",
		"     Account policy.",
		"  2. In a terminal in this repo's folder, put it in CLOUDFLARE_API_TOKEN at a prompt;",
		"     wrangler then uses it instead of your login:",
		"       cmd:        set /p CLOUDFLARE_API_TOKEN=Token: ",
		'       PowerShell: $env:CLOUDFLARE_API_TOKEN = Read-Host "Token"',
		'       bash:       read -rsp "Token: " CLOUDFLARE_API_TOKEN; export CLOUDFLARE_API_TOKEN',
		`  3. npx wrangler vectorize create ${name} --dimensions=${INDEX_DIMENSIONS} --metric=${INDEX_METRIC} --json`,
		"  4. Close the terminal window: that takes the token out, and in cmd it also clears the window's",
		"     history (F7), which keeps what you typed at the prompt. Or, to keep the window open:",
		"       cmd:        set CLOUDFLARE_API_TOKEN=",
		"       PowerShell: Remove-Item Env:CLOUDFLARE_API_TOKEN",
		"       bash:       unset CLOUDFLARE_API_TOKEN",
		"     Then delete the token in the dashboard, and run this script again with your login.",
	];
}

// 1. Logged in to Cloudflare? (`whoami --json` exits with an error when you aren't.)
const whoami = wrangler("whoami", "--json");
if (whoami.status !== 0) {
	console.log("Couldn't confirm your Cloudflare login. If you aren't logged in: npx wrangler login");
	console.log(`Wrangler said: ${whatWranglerSaid(whoami)}`);
	process.exit(1);
}
// In a new copy of this repo, wrangler.jsonc still has its author's account, and every step below would
// fail with an error about access. Caught here, it can say what to change. An API token may list no
// account at all, and that isn't a wrong account.
const accounts = JSON.parse(whoami.stdout).accounts ?? [];
if (rawConfig.account_id && accounts.length > 0 && !accounts.some((account) => account.id === rawConfig.account_id)) {
	console.log("The account_id in wrangler.jsonc isn't an account your login can use. Put yours there, then run this again:");
	for (const account of accounts) {
		console.log(`  ${account.id}  ${account.name}`);
	}
	process.exit(1);
}

// 2. The Vectorize index, before the secrets: it must exist before the deploy, and the secrets after.
if (!indexName) {
	console.log("wrangler.jsonc has no Vectorize index (vectorize[0].index_name). Add it, then run this again.");
	process.exit(1);
}
const indexes = wrangler("vectorize", "list", "--json");
if (indexes.status !== 0) {
	console.log("Couldn't list your Vectorize indexes. If wrangler says you lack access to Vectorize: npx wrangler login");
	console.log(`Wrangler said: ${whatWranglerSaid(indexes)}`);
	process.exit(1);
}
const index = JSON.parse(indexes.stdout).find((candidate) => candidate.name === indexName);
if (index === undefined) {
	// --json: wrangler only creates the index, without offering to change wrangler.jsonc, which
	// already has the binding.
	const created = wrangler("vectorize", "create", indexName, `--dimensions=${INDEX_DIMENSIONS}`, `--metric=${INDEX_METRIC}`, "--json");
	if (created.status !== 0) {
		console.log(`Couldn't create the Vectorize index ${indexName}.`);
		console.log(`Wrangler said: ${whatWranglerSaid(created)}`);
		console.log("");
		for (const line of createWithTokenSteps(indexName)) {
			console.log(line);
		}
		process.exit(1);
	}
	console.log(`[created] Vectorize index ${indexName} (${INDEX_DIMENSIONS} dimensions, ${INDEX_METRIC})`);
} else if (index.config?.dimensions !== INDEX_DIMENSIONS || index.config?.metric !== INDEX_METRIC) {
	// An index can't be changed: every upsert to this one would fail, so it has to be made again.
	console.log(`[wrong] Vectorize index ${indexName} has ${index.config?.dimensions} dimensions and the ${index.config?.metric} metric.`);
	console.log(`    The Worker needs ${INDEX_DIMENSIONS} and ${INDEX_METRIC}. Delete it, then run this again to create it right:`);
	console.log(`      npx wrangler vectorize delete ${indexName}`);
	process.exit(1);
} else {
	console.log(`[ok] Vectorize index ${indexName} exists (${INDEX_DIMENSIONS} dimensions, ${INDEX_METRIC})`);
}

// 3. Which secrets does the deployed Worker have? Only their names come back, never their values.
const listed = wrangler("secret", "list", "--format", "json");
if (listed.status !== 0) {
	console.log("Couldn't list the Worker's secrets. If it isn't deployed yet, deploy it, then run this again:");
	console.log("  npx wrangler deploy");
	console.log("  Or, if GitHub Actions deploys it for you, get it into main and wait for the deploy job to finish.");
	console.log(`Wrangler said: ${whatWranglerSaid(listed)}`);
	process.exit(1);
}
const existing = new Set(JSON.parse(listed.stdout).map((secret) => secret.name));

const missing = SECRETS.filter((secret) => !existing.has(secret.name));
for (const secret of SECRETS) {
	if (existing.has(secret.name)) {
		console.log(`[ok] ${secret.name} is set`);
	} else {
		console.log(`[missing] ${secret.name}`);
		for (const step of secret.steps) {
			console.log(`    ${step}`);
		}
	}
}

// 4. What to do by hand, once nothing is missing.
console.log("");
if (missing.length > 0) {
	console.log("Set the missing secrets, then run this again.");
	process.exit(1);
}
console.log("Everything is set. Below, put your own subdomain in place of <your-subdomain>.");
console.log("");
console.log("To connect Claude, add a custom connector at claude.ai/customize/connectors:");
console.log("  URL: the Worker's address, followed by /mcp. `npx wrangler deploy` prints the address, and so does");
console.log(`  the Cloudflare dashboard: Workers & Pages > ${rawConfig.name} > Settings > Domains & Routes.`);
console.log(`    ${workerUrl}/mcp`);
console.log("  Claude says no server answered that URL: without the token the Worker answers 404. Continue anyway.");
console.log('  Sign-in method: API key. Paste MCP_TOKEN, and under "Send as" choose "Authorization: Bearer".');
console.log("  Claude adds the word Bearer itself.");
console.log("  If there's no API key option, choose no sign-in and add one request header instead:");
console.log("    Authorization, with the value: Bearer <MCP_TOKEN>");
console.log("  There you type the word Bearer and a space yourself: Claude sends the value as typed.");
console.log("");
console.log("To index the notes on every push, add a webhook to the notes repo, once:");
console.log(`  GitHub > ${notesRepo} > Settings > Webhooks > Add webhook`);
console.log(`    Payload URL: ${workerUrl}/github-webhook`);
console.log("    Content type: application/json");
console.log("    Secret: WEBHOOK_SECRET, from your password manager");
console.log("    SSL verification: enabled");
console.log("    Which events: Just the push event");
console.log("  In the webhook's Recent Deliveries, the ping should get 200.");
console.log("");
console.log("Then index the notes that are already there, once (it asks for ADMIN_SECRET):");
console.log(`  node scripts/reindex.mjs ${workerUrl}`);
