import type { Client, FetchLike } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "../scripts/lib/connect.ts";
import { callTool, messageOf } from "../scripts/lib/tools.ts";
import type { Env } from "../src/env";
import { FakeAi } from "./helpers/fake-ai";
import { FakeVectorize } from "./helpers/fake-vectorize";
import { TEST_MCP_TOKEN, envWithIndex, fakeNotesRepo, fetchWorker } from "./helpers/worker";

/** What the scripts say when the Worker answers 404 (spec §11.1). */
const WRONG_URL_OR_TOKEN = "the Worker answered 404: the URL is wrong, or CEREBRO_MCP_TOKEN isn't the MCP_TOKEN set with `npx wrangler secret put MCP_TOKEN`";

/** What Node's fetch rejects with when the network fails: only "fetch failed", with the reason in its cause. */
function fetchFailed(cause: Error): TypeError {
	return new TypeError("fetch failed", { cause });
}

/** An error with a code, as Node gives for a failed DNS lookup or connection. */
function withCode(message: string, code: string): Error {
	return Object.assign(new Error(message), { code });
}

/** What `messageOf` says of the error `promise` rejects with: what the scripts print. */
async function failureOf(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
	} catch (error) {
		return messageOf(error);
	}
	throw new Error("It didn't fail");
}

// The MCP SDK's errors can hide why a request failed: with the network down, Node's fetch says only
// "fetch failed", and a 404 to the SDK's version probe reads as a server too old to know it.
describe("a failed request to the Worker", () => {
	let env: Env;
	/** When set, a request fails this way instead of reaching the Worker. */
	let failure: (() => Promise<Response>) | undefined;
	let client: Client | undefined;

	beforeEach(() => {
		vi.spyOn(globalThis, "fetch").mockImplementation(fakeNotesRepo().fetch);
		env = envWithIndex(new FakeAi(), new FakeVectorize());
		failure = undefined;
	});

	afterEach(async () => {
		await client?.close();
		client = undefined;
		vi.restoreAllMocks();
	});

	/** The network, as the scripts see it: the Worker in-process, unless `failure` is set. */
	const network: FetchLike = (url, init) => failure?.() ?? fetchWorker(String(url), init, env);

	function connectWith(token: string): Promise<Client> {
		return connect("https://cerebro.test", token, "cerebro-test", network);
	}

	// The Worker answers a wrong token as it answers a URL it doesn't serve (NFR1).
	it("says what a 404 means when the token is wrong", async () => {
		expect(await failureOf(connectWith("not-the-token"))).toBe(WRONG_URL_OR_TOKEN);
	});

	it("names the code of the network error, which Node's fetch keeps in its cause", async () => {
		failure = () => Promise.reject(fetchFailed(withCode("getaddrinfo ENOTFOUND cerebro-mcp.old.workers.dev", "ENOTFOUND")));

		expect(await failureOf(connectWith(TEST_MCP_TOKEN))).toBe("the network failed with ENOTFOUND");
	});

	// For localhost, Node tries both of its addresses, and the cause is an AggregateError with an empty message.
	it("names the code of an AggregateError, as Node gives for localhost", async () => {
		const refused = new AggregateError([withCode("connect ECONNREFUSED ::1:8787", "ECONNREFUSED"), withCode("connect ECONNREFUSED 127.0.0.1:8787", "ECONNREFUSED")], "");
		failure = () => Promise.reject(fetchFailed(Object.assign(refused, { code: "ECONNREFUSED" })));

		expect(await failureOf(connectWith(TEST_MCP_TOKEN))).toBe("the network failed with ECONNREFUSED");
	});

	// Only a fetch that rejects with a TypeError failed in the network (the Fetch standard's "network error").
	// An abort, by Ctrl+C or by the SDK's timeout, rejects with an AbortError, which isn't one.
	it("leaves a failure that isn't the network's, or that has no code, as the SDK says it", async () => {
		const failures = [
			fetchFailed(new Error("bad port")),
			new DOMException("This operation was aborted", "AbortError"),
			// Not a TypeError, though a network error's code is under it.
			new Error("aborted", { cause: withCode("read ECONNRESET", "ECONNRESET") }),
		];
		for (const reason of failures) {
			failure = () => Promise.reject(reason);

			const message = await failureOf(connectWith(TEST_MCP_TOKEN));

			expect(message).toContain(reason.message);
			expect(message).not.toContain("the network failed");
		}
	});

	it("leaves any other answer to the SDK, such as a 500", async () => {
		failure = () => Promise.resolve(new Response("Internal error", { status: 500 }));

		const message = await failureOf(connectWith(TEST_MCP_TOKEN));

		expect(message).toContain("HTTP 500");
		expect(message).not.toContain("404");
	});

	it("says why a tool call failed once connected", async () => {
		const connected = await connectWith(TEST_MCP_TOKEN);
		client = connected;

		failure = () => Promise.reject(fetchFailed(withCode("read ECONNRESET", "ECONNRESET")));
		expect(await failureOf(callTool(connected, "list_notes", {}))).toBe("the network failed with ECONNRESET");

		// As when MCP_TOKEN changes while a script runs.
		failure = () => Promise.resolve(new Response("Not found", { status: 404 }));
		expect(await failureOf(callTool(connected, "list_notes", {}))).toBe(WRONG_URL_OR_TOKEN);
	});
});
