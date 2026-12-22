import { Client, type FetchLike, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

/**
 * Connects the official MCP client to the server at `origin`, the way a Claude connector does: the
 * token goes in the Authorization header of every request (spec §7), and nowhere else.
 *
 * - Pinned to the 2026-07-28 protocol, every request names its method and tool in the Mcp-Method
 *   and Mcp-Name headers, which logs can group requests by.
 * - `name` goes in the User-Agent header too, so a script's requests can be told apart from Claude's.
 * - `fetch` stands in for the network in tests; the scripts leave it out.
 */
export async function connect(origin: string, token: string, name: string, fetch?: FetchLike): Promise<Client> {
	const client = new Client({ name, version: "0.1.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
	const transport = new StreamableHTTPClientTransport(new URL("/mcp", origin), {
		requestInit: { headers: { Authorization: `Bearer ${token}`, "User-Agent": name } },
		fetch,
	});
	await client.connect(transport);
	return client;
}
