import { describe, expect, it, vi } from "vitest";
import { type ToolEnv, toolEnv } from "../src/env";
import { TEST_ADMIN_SECRET, TEST_GITHUB_TOKEN, TEST_MCP_TOKEN, TEST_WEBHOOK_SECRET, connectMcp, testEnv } from "./helpers/worker";

/** Every request the Worker hands to the MCP handler, recorded by the wrapper below. */
const handedOver = vi.hoisted((): Request[] => []);
/** Every env the Worker builds an MCP server with, recorded by the second wrapper. */
const serverEnvs = vi.hoisted((): object[] => []);

// Wraps the MCP handler from `agents` to record each request the Worker hands it. The real handler
// still serves every request: the test only looks at what reaches it.
vi.mock("agents/mcp/server", async (importOriginal) => {
	const agents = await importOriginal<typeof import("agents/mcp/server")>();
	return {
		...agents,
		createMcpHandler: (...args: Parameters<typeof agents.createMcpHandler>) => {
			const handler = agents.createMcpHandler(...args);
			return (request: Request, env: unknown, ctx: ExecutionContext) => {
				handedOver.push(request);
				return handler(request, env, ctx);
			};
		},
	};
});

// Wraps createServer the same way, to record the env the tools get. The real server is still built.
vi.mock("../src/server", async (importOriginal) => {
	const server = await importOriginal<typeof import("../src/server")>();
	return {
		...server,
		createServer: (env: Parameters<typeof server.createServer>[0]) => {
			serverEnvs.push(env);
			return server.createServer(env);
		},
	};
});

// The MCP SDK passes the whole request, headers included, on to the server's code. Nothing there
// needs the token, so the request the Worker hands on doesn't carry it (ADR 010).
describe("the request the MCP handler gets", () => {
	it("doesn't carry the token", async () => {
		const client = await connectMcp();
		await client.listTools();
		await client.close();

		// The client's requests reached the handler...
		expect(handedOver.length).toBeGreaterThan(0);
		for (const request of handedOver) {
			// ...without the Authorization header, and with the token nowhere in their URL or headers.
			expect(request.headers.has("Authorization")).toBe(false);
			expect(request.url).not.toContain(TEST_MCP_TOKEN);
			expect(JSON.stringify([...request.headers])).not.toContain(TEST_MCP_TOKEN);
		}
	});
});

// Only the checks at the door need MCP_TOKEN, WEBHOOK_SECRET and ADMIN_SECRET. The tools get env
// without them, and with the GITHUB_TOKEN they do need (ADR 010).
describe("the env the tools get", () => {
	it("has GITHUB_TOKEN, and none of the secrets that open a route", async () => {
		const client = await connectMcp();
		await client.listTools();
		await client.close();

		expect(serverEnvs.length).toBeGreaterThan(0);
		for (const env of serverEnvs) {
			// The keys are gone, not just set to undefined.
			expect(env).not.toHaveProperty("MCP_TOKEN");
			expect(env).not.toHaveProperty("WEBHOOK_SECRET");
			expect(env).not.toHaveProperty("ADMIN_SECRET");
			expect(env).toHaveProperty("GITHUB_TOKEN", TEST_GITHUB_TOKEN);
			for (const secret of [TEST_MCP_TOKEN, TEST_WEBHOOK_SECRET, TEST_ADMIN_SECRET]) {
				expect(JSON.stringify(env)).not.toContain(secret);
			}
		}
	});

	// Checked by `npm run typecheck`, not by Vitest: each line after an @ts-expect-error must fail to compile.
	it("has none of them in its type either, so a tool that mentions one doesn't compile", () => {
		const forTools: ToolEnv = toolEnv(testEnv);

		// @ts-expect-error ToolEnv has no MCP_TOKEN. If it ever gets one, the typecheck fails here.
		expect(forTools.MCP_TOKEN).toBeUndefined();
		// @ts-expect-error ToolEnv has no WEBHOOK_SECRET.
		expect(forTools.WEBHOOK_SECRET).toBeUndefined();
		// @ts-expect-error ToolEnv has no ADMIN_SECRET.
		expect(forTools.ADMIN_SECRET).toBeUndefined();
	});
});
