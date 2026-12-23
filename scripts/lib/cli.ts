/**
 * What eval.ts and measure.ts share at the terminal: the token from the environment, and connecting
 * with a hint when it fails. Node only, and untested, like the rest of the scripts' terminal code: it
 * reads the environment and prints.
 */
import type { Client } from "@modelcontextprotocol/client";
import { connect } from "./connect.ts";
import { messageOf } from "./tools.ts";

/**
 * The MCP token, from the CEREBRO_MCP_TOKEN environment variable (spec §8), never from an argument
 * or a file. Without it, undefined, with how to set it printed.
 */
export function tokenFromEnvironment(): string | undefined {
	const token = process.env.CEREBRO_MCP_TOKEN?.trim();
	if (token) {
		return token;
	}
	console.log("Set CEREBRO_MCP_TOKEN to the MCP token first, at a prompt, in a cmd window opened for this:");
	console.log("  set /p CEREBRO_MCP_TOKEN=MCP_TOKEN: ");
	console.log("Close that window when you're done: what you type stays in its history (F7) until then.");
	return undefined;
}

/**
 * The last line of a script that read the token. A token typed at a cmd prompt with `set /p` stays in
 * that window's history (F7) until the window closes; one set as in spec §8 stays where it is anyway.
 */
export function remindToCloseWindow(): void {
	console.log("");
	console.log("When you're done in this window, close it: a token typed at its prompt (set /p) stays in its history (F7) until then.");
}

/** Connects to the Worker at `origin` as `name`, or gives undefined with what to check printed. */
export async function connectOrExplain(origin: string, token: string, name: string): Promise<Client | undefined> {
	try {
		return await connect(origin, token, name);
	} catch (error) {
		console.log(`Couldn't connect to ${origin}/mcp: ${messageOf(error)}`);
		// The Worker answers 404 to a wrong token, as if the route didn't exist (NFR1).
		console.log("A 404 means a wrong URL, or a CEREBRO_MCP_TOKEN that isn't the MCP_TOKEN set with `npx wrangler secret put MCP_TOKEN`.");
		return undefined;
	}
}
