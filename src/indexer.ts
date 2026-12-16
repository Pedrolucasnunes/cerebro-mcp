/**
 * Indexing: keeps the vectors of a note in Vectorize in step with the note as it is on the branch now
 * (spec §4.2, §5.2, §5.3, ADR 011). The webhook and the reindex both index this way.
 */
import { MAX_CHUNKS, chunkNote, embeddingText } from "./chunks";
import { GitHubError, type NotesRepo, readFile } from "./github";
import { type IndexStep, logIndexFailed, logNoteTooLong } from "./log";

/**
 * The most notes one request indexes: a push to the webhook, or a page of the reindex.
 *
 * Workers Free allows 50 subrequests per request. Cloudflare's limits page gives R2, KV and D1 as
 * examples of services whose calls are subrequests, and lists a separate limit of 1,000 subrequests to
 * "internal services", without saying which of the two limits Workers AI and Vectorize fall under: we
 * assume the 50, and that's why this is 10. Indexing a note takes up to 4 calls: read it on GitHub,
 * embed its chunks, upsert their vectors and delete the leftovers. 10 notes take up to 40; the reindex
 * adds 1 to list the notes, so 41 in all, under 50.
 */
export const MAX_NOTES_PER_REQUEST = 10;

/** The embedding model (ADR 003): multilingual, because the notes are in Portuguese. 1024 numbers per text. */
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

/** How much of a chunk's text its metadata keeps, so search results need no GitHub call (spec §4.2). */
const METADATA_TEXT_LENGTH = 1000;

/** Where indexing reads the notes, and the two bindings it uses. */
export interface IndexTarget {
	notes: NotesRepo;
	ai: Ai;
	vectors: VectorizeIndex;
}

/** What indexing some notes did: how many are now in step with the branch, and which ones failed. */
export interface IndexResult {
	indexed: number;
	failed: string[];
}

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

/**
 * Brings each note at `paths` in step with the branch, all at once: most of the time goes to waiting
 * on GitHub, Workers AI and Vectorize. A note that fails is logged (`index_failed`) and listed in
 * `failed`, and the others go on. Nothing retries (spec §10).
 */
export async function syncNotes(target: IndexTarget, paths: readonly string[]): Promise<IndexResult> {
	const worked = await Promise.all(paths.map((path) => trySyncNote(target, path)));
	const failed = paths.filter((_, position) => !worked[position]);
	return { indexed: paths.length - failed.length, failed };
}

/** Indexes one note, and says whether it worked. A failure is logged here, not thrown. */
async function trySyncNote(target: IndexTarget, path: string): Promise<boolean> {
	try {
		await syncNote(target, path);
		return true;
	} catch (error) {
		// Every step that can fail runs through `step`, so this is an IndexError. Anything else is a
		// bug in this code, not a failure to index, so it isn't logged as one: it's thrown on, and
		// fails the test that hits it.
		if (!(error instanceof IndexError)) {
			throw error;
		}
		logIndexFailed(path, error.step, error.reason);
		return false;
	}
}

/**
 * Brings the vectors of the note at `path` in step with the branch. If the note is there, its chunks
 * replace its vectors; if not, its vectors are deleted. It reads the branch, not the commit a push
 * named, so a delivery that arrives late, or again, still ends with the note as it is now (ADR 011).
 */
async function syncNote({ notes, ai, vectors }: IndexTarget, path: string): Promise<void> {
	const ids = await vectorIds(path);
	const file = await step("read", () => readFile(notes, path));
	if (file === undefined) {
		// Not on the branch: deleted, or never a note. Nothing of it stays in search.
		await step("delete", () => vectors.deleteByIds(ids));
		return;
	}
	if (file.content === undefined) {
		// GitHub doesn't send the text of a file over 1 MB (spec §10). Its vectors stay as they were.
		throw new IndexError("read", "over 1 MB");
	}

	const note = chunkNote(path, file.content);
	if (note.tooLong) {
		logNoteTooLong(path);
	}
	// A note with no text to search has no chunks: no embeddings to ask for, only vectors to delete.
	if (note.chunks.length > 0) {
		const embeddings = await step("embed", () => embed(ai, note.chunks.map((chunk) => embeddingText(note.title, chunk))));
		await step("upsert", () =>
			vectors.upsert(
				note.chunks.map((chunk, seq) => ({
					id: ids[seq],
					values: embeddings[seq],
					metadata: { path, seq, heading: chunk.heading, text: metadataText(chunk.text) },
				})),
			),
		);
	}
	// The ids past the note's last chunk, so whatever a longer version of the note left is deleted.
	// Vectorize ignores ids it doesn't have, so this needs no call to find out which ones exist.
	const leftovers = ids.slice(note.chunks.length);
	if (leftovers.length > 0) {
		await step("delete", () => vectors.deleteByIds(leftovers));
	}
}

/** The embeddings of `texts`, in one Workers AI call: one list of 1024 numbers per text, in order. */
async function embed(ai: Ai, texts: string[]): Promise<number[][]> {
	// truncate_inputs: a text too long for the model is cut, instead of failing the whole note.
	const result = await ai.run(EMBEDDING_MODEL, { text: texts, truncate_inputs: true });
	// bge-m3 answers in other shapes for other inputs (a query, a queued batch); for texts it's `data`.
	const data = "data" in result ? result.data : undefined;
	if (data === undefined || data.length !== texts.length) {
		throw new Error("Workers AI didn't answer with one embedding per text");
	}
	return data;
}

/** The first 1,000 characters of a chunk's text, for its metadata. */
function metadataText(text: string): string {
	const cut = text.slice(0, METADATA_TEXT_LENGTH);
	// An emoji, say, takes two UTF-16 units. If the cut fell between them, its first half goes too.
	return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** A note's indexing failed at `step`. `reason` says why, when this code knows it in words safe to log. */
class IndexError extends Error {
	constructor(
		readonly step: IndexStep,
		readonly reason?: string,
	) {
		super(`Indexing failed at the ${step} step`);
	}
}

/**
 * Runs one step of indexing a note, so a failure names the step. Only a GitHubError's message is
 * kept as the reason ("GitHub answered 500"): it's known to hold no content. Other errors, from
 * Workers AI, Vectorize or the network, might quote what they were sent, so they aren't logged (NFR7).
 */
async function step<T>(name: IndexStep, work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		throw new IndexError(name, error instanceof GitHubError ? error.message : undefined);
	}
}
