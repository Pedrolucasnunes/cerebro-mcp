import { createMcpHandler } from "agents/mcp/server";
import { type Env, toolEnv } from "./env";
import { handleReindex } from "./reindex";
import { bearerToken, isSameSecret } from "./secrets";
import { createServer } from "./server";
import { handleWebhook } from "./webhook";

/** The MCP route. Clients send MCP_TOKEN in the header `Authorization: Bearer <MCP_TOKEN>` (ADR 010). */
const MCP_PATH = "/mcp";
/** GitHub's push webhook. GitHub signs each delivery with WEBHOOK_SECRET (spec §5.2). */
const WEBHOOK_PATH = "/github-webhook";
/** The reindex. scripts/reindex.mjs sends ADMIN_SECRET as `Authorization: Bearer <ADMIN_SECRET>` (spec §5.3). */
const REINDEX_PATH = "/admin/reindex";

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const { pathname } = new URL(request.url);
		const token = bearerToken(request);

		// Each route has its own secret, so the MCP token never ends up in GitHub's webhook settings
		// (spec §2). Fail closed: while a route's secret isn't set, that route answers like one that
		// doesn't exist. The paths aren't secrets, so plain comparisons will do; secrets are compared
		// in constant time.
		if (pathname === WEBHOOK_PATH && request.method === "POST" && env.WEBHOOK_SECRET) {
			// The secret signs the body, so it's checked there: a bad signature gets 401 (spec §5.2).
			return handleWebhook(request, env, ctx, env.WEBHOOK_SECRET);
		}
		if (pathname === REINDEX_PATH && request.method === "POST" && token !== undefined && env.ADMIN_SECRET && isSameSecret(token, env.ADMIN_SECRET)) {
			return handleReindex(request, env);
		}
		if (pathname !== MCP_PATH || token === undefined || !env.MCP_TOKEN || !isSameSecret(token, env.MCP_TOKEN)) {
			return notFound();
		}

		// The MCP SDK passes the whole request, headers included, on to the server's code. Nothing there
		// needs the token, so the request handed on doesn't carry it.
		const headers = new Headers(request.headers);
		headers.delete("Authorization");
		// For the same reason, the tools get env without the routes' secrets: only the checks above need them (ADR 010).
		const forTools = toolEnv(env);
		// A handler per request, so the tools get this request's env (the secrets and the vars).
		// `route` is the handler's default, set here so its own path check uses the same constant as ours.
		const handler = createMcpHandler(() => createServer(forTools), { route: MCP_PATH });
		return handler(new Request(request, { headers }), forTools, ctx);
	},
} satisfies ExportedHandler<Env>;

/** One answer for every request that doesn't get in, so the server looks like it doesn't exist. */
function notFound(): Response {
	return new Response("Not Found", { status: 404 });
}
