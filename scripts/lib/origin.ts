/**
 * The origin (scheme, host and port) of the Worker's URL, or undefined when it isn't one a script may
 * send the token to: https, or http for a Worker running on this computer. Only the origin counts,
 * so a URL with a path, like .../mcp, works too.
 *
 * The same rule as reindex.mjs. That one can't be imported: it's a .mjs file that runs as soon as it's
 * loaded, and it stays as it is (ADR 014).
 */
export function workerOrigin(address: string | undefined): string | undefined {
	if (!address) {
		return undefined;
	}
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		return undefined;
	}
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	// Over plain http, anyone on the way could read the token, so http is only for this computer.
	if (url.protocol === "https:" || (url.protocol === "http:" && local)) {
		return url.origin;
	}
	return undefined;
}
