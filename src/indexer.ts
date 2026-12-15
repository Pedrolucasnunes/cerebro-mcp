/**
 * Indexing: keeps the vectors of a note in Vectorize in step with the note on the branch
 * (spec §4.2, §5.2, §5.3).
 */
import { MAX_CHUNKS } from "./chunks";

/**
 * The ids of a note's vectors, one per possible chunk: "<hash>:0" to "<hash>:39", where <hash> is the
 * first 12 bytes of SHA-256(path), in hex (spec §4.2). Vectorize caps an id at 64 bytes and a path
 * can be longer, so the id carries a hash of the path, and the path itself goes in the metadata. The
 * same path always gives the same ids, so indexing a note again replaces its vectors.
 */
export async function vectorIds(path: string): Promise<string[]> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(path)));
	const hash = digest.slice(0, 12).toHex();
	return Array.from({ length: MAX_CHUNKS }, (_, seq) => `${hash}:${seq}`);
}
