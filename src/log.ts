/**
 * What the Worker logs: only indexing problems, each as one object, so Workers Logs (Workers →
 * cerebro-mcp → Logs) can filter on its fields. The MCP route logs nothing (spec §7).
 *
 * Our code never logs note content, secrets, or a request's URL or headers (NFR7): these functions
 * are the only place that logs, and they take only an event's name, a note's path, a step, a count,
 * and a reason this code wrote itself. Cloudflare still adds the request's URL to every event, so a
 * route that logs can't have anything private in its URL (spec §7).
 */

/** The steps of indexing a note (spec §5.2), named in `index_failed`. */
export type IndexStep = "read" | "embed" | "upsert" | "delete";

/** A note couldn't be indexed, so search may show an older version of it, or none (spec §10). */
export function logIndexFailed(path: string, step: IndexStep, reason?: string): void {
	console.error({ event: "index_failed", path, step, ...(reason === undefined ? {} : { reason }) });
}

/** A note has more than 40 chunks, and only the first 40 are indexed (spec §4.3). */
export function logNoteTooLong(path: string): void {
	console.warn({ event: "note_too_long", path });
}

/** A push touched more notes than one request can index; `count` is how many (spec §5.2). */
export function logPushTooLarge(count: number): void {
	console.warn({ event: "push_too_large", count });
}
