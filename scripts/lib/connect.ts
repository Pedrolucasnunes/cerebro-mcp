import { Client, type FetchLike, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { RequestError } from "./tools.ts";

/**
 * Connects the official MCP client to the server at `origin`, the way a Claude connector does: the
 * token goes in the Authorization header of every request (spec §7), and nowhere else.
 *
 * - Pinned to the 2026-07-28 protocol, every request names its method and tool in the Mcp-Method
 *   and Mcp-Name headers, which logs can group requests by.
 * - `name` goes in the User-Agent header too, so a script's requests can be told apart from Claude's.
 * - Every request goes through `explainFailures`, which names the network error's code when the network
 *   fails before the Worker answers, and says what a 404 means.
 * - `fetch` stands in for the network in tests; the scripts leave it out.
 */
export async function connect(origin: string, token: string, name: string, fetch?: FetchLike): Promise<Client> {
	const client = new Client({ name, version: "0.1.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
	const transport = new StreamableHTTPClientTransport(new URL("/mcp", origin), {
		requestInit: { headers: { Authorization: `Bearer ${token}`, "User-Agent": name } },
		fetch: explainFailures(fetch),
	});
	await client.connect(transport);
	return client;
}

/**
 * `fetch`, or the global one, with a RequestError that says why a request failed, where the SDK's own
 * errors don't (spec §11.1):
 * - The network failed before the Worker answered: Node's fetch says only "fetch failed", and keeps the
 *   error code in its cause.
 * - The Worker answered 404, as it does to a wrong token and to a URL it doesn't serve (NFR1). The SDK
 *   takes a 404 to its version probe for a server too old to know it, and then doesn't mention the 404.
 * Anything else keeps the SDK's words: any other status, an abort (by Ctrl+C or by the SDK's timeout),
 * and a failure after the answer's headers arrive, such as a connection cut while its body streams,
 * which this wrapper doesn't see.
 */
function explainFailures(fetch?: FetchLike): FetchLike {
	return async (url, init) => {
		let response: Response;
		try {
			response = await (fetch ? fetch(url, init) : globalThis.fetch(url, init));
		} catch (error) {
			const code = networkCodeOf(error);
			if (code === undefined) {
				throw error;
			}
			throw new RequestError(`the network failed with ${code}`, { cause: error });
		}
		if (response.status === 404) {
			// Nothing reads this answer, so cancel its body: that frees the connection.
			await response.body?.cancel();
			throw new RequestError("the Worker answered 404: the URL is wrong, or CEREBRO_MCP_TOKEN isn't the MCP_TOKEN set with `npx wrangler secret put MCP_TOKEN`");
		}
		return response;
	};
}

/**
 * The code of the network error that made a fetch fail, such as ENOTFOUND for a host name that doesn't
 * exist, or undefined when there's none. The Fetch standard rejects with a TypeError when the network
 * fails, and Node's keeps the reason in its cause: an error with a code, or, for localhost, which has two
 * addresses, an AggregateError with one. Any other rejection isn't the network's, such as an abort, by
 * Ctrl+C or by the SDK's timeout, which rejects with an AbortError.
 */
function networkCodeOf(error: unknown): string | undefined {
	if (!(error instanceof TypeError)) {
		return undefined;
	}
	for (let cause = error.cause; cause instanceof Error; cause = cause.cause) {
		if ("code" in cause && typeof cause.code === "string") {
			return cause.code;
		}
	}
	return undefined;
}
