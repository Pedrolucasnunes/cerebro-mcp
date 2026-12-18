/**
 * Search by meaning (spec §5.4): from the passages closest to a query, the notes they belong to.
 */

/**
 * How many passages a search asks Vectorize for: the most a V2 index returns along with their
 * metadata, which search needs to name each passage's note (ADR 012). Search keeps each note's best
 * passage, so these can come from fewer notes than were asked for (spec §10).
 */
export const CLOSEST_CHUNKS = 50;

/** One note in a search's results: its closest passage, that passage's heading and its score. */
export interface SearchResult {
	/** The note's path, as read_note takes it. */
	path: string;
	/** The heading of the passage's section, or the note's title for text before its first heading (spec §4.3). */
	heading: string;
	/** How close the passage is to the query: their cosine similarity as Vectorize approximates it, from -1 to 1. */
	score: number;
	/** The passage's first 1,000 characters (spec §4.2). */
	text: string;
}

/**
 * The `limit` notes with the closest passages among `matches`, closest first, each with its best
 * passage. When the matches come from fewer notes than `limit`, fewer come back.
 *
 * If the matches are the closest passages of all, these are the closest notes of all, in order: if
 * any passage of a note is among the matches, so is its best one, and a note with no passage among
 * them is no closer than the farthest match. Vectorize approximates the scores, though, which can
 * also change which passages come back, so notes that are nearly tied can trade places (spec §10,
 * ADR 012).
 */
export function bestPerNote(matches: readonly VectorizeMatch[], limit: number): SearchResult[] {
	const best = new Map<string, SearchResult>();
	for (const { score, metadata } of matches) {
		const path = metadata?.path;
		const heading = metadata?.heading;
		const text = metadata?.text;
		// The indexer writes all three on every vector (spec §4.2). A vector without them, put in the
		// index by hand, say, can't be shown as a note: it's left out, instead of failing the search.
		if (typeof path !== "string" || typeof heading !== "string" || typeof text !== "string") {
			continue;
		}
		const current = best.get(path);
		if (current === undefined || score > current.score) {
			best.set(path, { path, heading, score, text });
		}
	}
	// Vectorize's docs don't say the matches come closest first, so the notes are sorted here. Equal
	// scores go by path, so the same matches always give the same order.
	return [...best.values()].sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)).slice(0, limit);
}
