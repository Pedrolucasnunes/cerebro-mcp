/**
 * Embeddings: turning text into the 1024 numbers Vectorize compares (ADR 003).
 *
 * Indexing and search both come here, and they must: a search compares the query's numbers with the
 * chunks' numbers, which only means something when the same model made both.
 */

/** The embedding model (ADR 003): multilingual, because the notes are in Portuguese. 1024 numbers per text. */
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

/** The embeddings of `texts`, in one Workers AI call: one list of 1024 numbers per text, in order. */
export async function embed(ai: Ai, texts: string[]): Promise<number[][]> {
	// truncate_inputs: a text too long for the model is cut, instead of failing the whole note.
	const result = await ai.run(EMBEDDING_MODEL, { text: texts, truncate_inputs: true });
	// bge-m3 answers in other shapes for other inputs (a `query` with `contexts` to rank, a queued
	// batch); for `text` it's `data`. Search embeds its query as `text` too, like a chunk.
	const data = "data" in result ? result.data : undefined;
	if (data === undefined || data.length !== texts.length) {
		throw new Error("Workers AI didn't answer with one embedding per text");
	}
	return data;
}
