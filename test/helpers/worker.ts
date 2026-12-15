import { Client, StreamableHTTPClientTransport, type CallToolResult } from "@modelcontextprotocol/client";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import type { Env } from "../../src/env";
import worker from "../../src/index";
import type { FakeAi } from "./fake-ai";
import { FakeGitHub } from "./fake-github";
import type { FakeVectorize } from "./fake-vectorize";

/** The env from vitest.config.ts, typed with the secrets the Worker expects. */
export const testEnv = env as Env;

/** The test token from vitest.config.ts. */
export const TEST_MCP_TOKEN = required(testEnv.MCP_TOKEN, "MCP_TOKEN");
/** The test GitHub token from vitest.config.ts. */
export const TEST_GITHUB_TOKEN = required(testEnv.GITHUB_TOKEN, "GITHUB_TOKEN");
/** The test webhook secret from vitest.config.ts. */
export const TEST_WEBHOOK_SECRET = required(testEnv.WEBHOOK_SECRET, "WEBHOOK_SECRET");
/** The test admin token from vitest.config.ts. */
export const TEST_ADMIN_SECRET = required(testEnv.ADMIN_SECRET, "ADMIN_SECRET");

/** Where the tests pretend the Worker runs. Any host works: requests never leave the process. */
const ORIGIN = "https://cerebro.test";

/** How the Worker's fetch handler types its request: one that came through Cloudflare's edge. */
type IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

/** A fake GitHub for the repo, branch and token in vitest.config.ts, with no files yet. */
export function fakeNotesRepo(): FakeGitHub {
	return new FakeGitHub({ name: "test-owner/test-notes", branch: "test-branch", token: TEST_GITHUB_TOKEN });
}

/**
 * Sends a request to the Worker's fetch handler, in-process. With `envOverride`, the handler gets
 * that env instead of the one from vitest.config.ts (to test a missing secret, say).
 */
export function fetchWorker(pathOrUrl: string, init?: RequestInit, envOverride?: Env): Promise<Response> {
	const request = incoming(pathOrUrl, init);
	if (envOverride) {
		return worker.fetch(request, envOverride, createExecutionContext());
	}
	return exports.default.fetch(request);
}

/**
 * Sends a request to the Worker's fetch handler with `env`, like `fetchWorker`, and gives its answer
 * together with `background`: a promise that settles once the work the Worker left running after
 * answering (`ctx.waitUntil`) is done. A test awaits it to see what that work did.
 */
export async function fetchWorkerWithBackground(pathOrUrl: string, init: RequestInit, env: Env): Promise<{ response: Response; background: Promise<void> }> {
	const ctx = createExecutionContext();
	const response = await worker.fetch(incoming(pathOrUrl, init), env, ctx);
	return { response, background: waitOnExecutionContext(ctx) };
}

/**
 * The env from vitest.config.ts with fakes for the Workers AI and Vectorize bindings, which have no
 * local copy. The casts stand in for the bindings' types: the fakes have only the methods the Worker
 * calls. `overrides` changes other values, to test a missing secret, say.
 */
export function envWithIndex(ai: FakeAi, vectorize: FakeVectorize, overrides: Partial<Env> = {}): Env {
	return { ...testEnv, AI: ai as unknown as Ai, VECTORS: vectorize as unknown as VectorizeIndex, ...overrides };
}

/** A request to the Worker at `pathOrUrl`, as its fetch handler types one. */
function incoming(pathOrUrl: string, init?: RequestInit): IncomingRequest {
	// The cast stands in for the edge: in tests nothing fills in `request.cf`, and the Worker never reads it.
	return new Request(new URL(pathOrUrl, ORIGIN), init) as IncomingRequest;
}

/**
 * A well-formed MCP request (a 2025-era `initialize`): even a valid MCP call gets 404 without the
 * right token. `authorization` is the value of its Authorization header; without it, there's none.
 */
export function mcpInitialize(authorization?: string): RequestInit {
	const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json, text/event-stream" });
	if (authorization !== undefined) {
		headers.set("Authorization", authorization);
	}
	return {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2025-11-25",
				capabilities: {},
				clientInfo: { name: "cerebro-tests", version: "1.0.0" },
			},
		}),
	};
}

/** The MCP protocol eras the Worker serves at the same URL: the 2025 handshake, and 2026-07-28. */
export const ERAS = ["2025", "2026-07-28"] as const;
export type Era = (typeof ERAS)[number];

/**
 * Connects the official MCP client to the Worker the way Claude would, but in-process: the client's
 * HTTP requests go straight to the Worker's fetch handler.
 */
export async function connectMcp(options: { era?: Era; env?: Env } = {}): Promise<Client> {
	const client = new Client(
		{ name: "cerebro-tests", version: "1.0.0" },
		// The client speaks the 2025 protocol unless it's pinned to the 2026-07-28 one.
		options.era === "2026-07-28" ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {},
	);
	const token = (options.env ?? testEnv).MCP_TOKEN;
	const transport = new StreamableHTTPClientTransport(new URL("/mcp", ORIGIN), {
		// Like a Claude connector with a request header: every request carries the token.
		requestInit: { headers: { Authorization: `Bearer ${token}` } },
		fetch: (url, init) => fetchWorker(String(url), init, options.env),
	});
	await client.connect(transport);
	return client;
}

/** The text of a tool result. Every tool here answers with one text block. */
export function toolText(result: CallToolResult): string {
	const [block] = result.content;
	if (block?.type !== "text") {
		throw new Error(`Expected one text block, got ${JSON.stringify(result.content)}`);
	}
	return block.text;
}

function required(value: string | undefined, name: string): string {
	if (!value) {
		throw new Error(`vitest.config.ts must set ${name} for the tests`);
	}
	return value;
}
