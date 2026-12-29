import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { ERAS, TEST_MCP_TOKEN, connectMcp, fetchWorker } from "./helpers/worker";

// The tools change only in a deploy, so the server has no change to announce while it runs, and says so
// (ADR 017). While it promised to announce them, clients kept a `subscriptions/listen` request open for
// minutes, waiting (spec §10).
describe("a server that never announces changes to its tool list", () => {
	let client: Client | undefined;

	afterEach(async () => {
		await client?.close();
		client = undefined;
	});

	it.each(ERAS)("says so to a %s client", async (era) => {
		client = await connectMcp({ era });

		expect(client.getServerCapabilities()?.tools).toEqual({ listChanged: false });
	});

	// Opening the stream is part of connecting, so a client that was going to has done it by then.
	it("gets no subscriptions/listen from the official client, even one that wants to hear of changes", async () => {
		const methods: (string | null)[] = [];
		client = new Client(
			{ name: "cerebro-tests", version: "1.0.0" },
			{ versionNegotiation: { mode: { pin: "2026-07-28" } }, listChanged: { tools: { onChanged: () => {} } } },
		);
		await client.connect(
			new StreamableHTTPClientTransport(new URL("https://cerebro.test/mcp"), {
				requestInit: { headers: { Authorization: `Bearer ${TEST_MCP_TOKEN}` } },
				fetch: (url, init) => {
					methods.push(new Headers(init?.headers).get("Mcp-Method"));
					return fetchWorker(String(url), init);
				},
			}),
		);

		expect(methods).toEqual(["server/discover"]);
	});

	it("ends at once the subscriptions/listen of a client that opens it anyway", async () => {
		client = await connectMcp({ era: "2026-07-28" });

		const stream = await client.listen({ toolsListChanged: true });

		// "graceful" means that the server ended it on purpose; a dropped connection would be "remote".
		const stillOpen = new Promise((resolve) => setTimeout(() => resolve("still open after a second"), 1_000));
		expect(await Promise.race([stream.closed, stillOpen])).toBe("graceful");
		// What the server agreed to announce: nothing.
		expect(stream.honoredFilter).toEqual({});
	});
});
