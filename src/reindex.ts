/**
 * The reindex (spec §5.3): indexes one page of notes, each as it is on the branch now, and says where
 * the next page starts. scripts/reindex.mjs calls it page by page, until next_cursor is null. It only
 * adds and updates: the vectors of a note deleted while the webhook was down stay (spec §10).
 */
import type { Env } from "./env";
import { GitHubError, listFiles } from "./github";
import { MAX_NOTES_PER_REQUEST, syncNotes } from "./indexer";
import { isNote } from "./notes";
import { MISSING_GITHUB_TOKEN, notesRepo } from "./tools/results";

/** Handles a request to /admin/reindex?cursor=<n>, already known to carry ADMIN_SECRET. */
export async function handleReindex(request: Request, env: Env): Promise<Response> {
	const cursor = parseCursor(new URL(request.url).searchParams.get("cursor"));
	if (cursor === undefined) {
		return Response.json({ error: "The cursor must be a whole number, 0 or more." }, { status: 400 });
	}
	const notes = notesRepo(env);
	if (notes === undefined) {
		return Response.json({ error: MISSING_GITHUB_TOKEN }, { status: 500 });
	}

	// Every note, in one call, every time: a page is a position in that list. A note added or deleted
	// between two pages shifts the positions by one, and running the reindex again fixes that (NFR3).
	let paths: string[];
	try {
		paths = (await listFiles(notes)).filter(isNote);
	} catch (error) {
		const why = error instanceof GitHubError ? error.message : "GitHub didn't answer";
		return Response.json({ error: `Couldn't list the notes: ${why}.` }, { status: 500 });
	}

	const { indexed, failed } = await syncNotes({ notes, ai: env.AI, vectors: env.VECTORS }, paths.slice(cursor, cursor + MAX_NOTES_PER_REQUEST));
	const next = cursor + MAX_NOTES_PER_REQUEST;
	return Response.json({ indexed, failed, next_cursor: next < paths.length ? next : null });
}

/** The cursor in the query string: 0 when there's none, undefined when it isn't a whole number from 0 up. */
function parseCursor(raw: string | null): number | undefined {
	if (raw === null) {
		return 0;
	}
	// Digits only. Number() alone would also take "1e3", " 1", "0x10" and "".
	if (!/^\d+$/.test(raw)) {
		return undefined;
	}
	const cursor = Number(raw);
	// Past 2^53 a number can't count by one, so a cursor that big is no position.
	return Number.isSafeInteger(cursor) ? cursor : undefined;
}
