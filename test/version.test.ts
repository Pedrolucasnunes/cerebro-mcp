import type { Client } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { version } from "../package.json";
import { ERAS, connectMcp } from "./helpers/worker";

// Clients read the version when they connect, and Claude Code writes it in its log. It has to be the
// release's, so it's written in one place, package.json.
describe("the version the server tells its clients", () => {
	let client: Client | undefined;

	afterEach(async () => {
		await client?.close();
		client = undefined;
	});

	it.each(ERAS)("is the one in package.json, for a %s client", async (era) => {
		client = await connectMcp({ era });

		expect(client.getServerVersion()).toMatchObject({ name: "cerebro-mcp", version });
	});
});
