/**
 * An in-memory stand-in for the Vectorize binding (`env.VECTORS`), for the calls the Worker makes:
 * `upsert` and `deleteByIds` to keep the index in step, and `query` to search it. Tests put it in the
 * env they hand the Worker.
 *
 * It behaves like the real index where the Worker depends on it: an upsert replaces a vector whole,
 * values and metadata; a delete of an id that isn't there is no error; and like the docs' limits, it
 * refuses a vector without the index's 1024 numbers, an id over 64 bytes, metadata over 10 KiB and a
 * batch over 1,000 vectors. Both calls answer `{ mutationId }`, as the binding of an index made with
 * `wrangler vectorize create` does. The real index applies a change later, minutes later in PR 3's
 * manual test (spec §3); this one at once.
 *
 * A query answers as Vectorize's docs say a V2 index does (spec §5.4): `{ count, matches }`, closest
 * first, each match with its id and score, plus its values and metadata only when asked for. It
 * refuses a query outside what the V2 docs describe, and one it doesn't model (see `checkQuery`).
 * One difference: its scores are exact cosines, while the real index's are "an approximation of the
 * real distance/similarity" unless the query asks for the values (ADR 012). So tests keep the scores
 * they compare well apart, never nearly tied.
 */
import { DIMENSIONS } from "./fake-ai";

/** A call the Worker made: the ids it named, or for a query, the options it passed. */
type Call = { method: "upsert" | "deleteByIds"; ids: string[] } | { method: "query"; options: VectorizeQueryOptions };

export class FakeVectorize {
	/** The index: each vector by its id. */
	readonly vectors = new Map<string, VectorizeVector>();
	/** Every call the Worker made, in order. */
	readonly calls: Call[] = [];
	/** When set, every call to that method fails, as during an outage. */
	failOn: "upsert" | "deleteByIds" | "query" | undefined;

	readonly upsert = async (vectors: VectorizeVector[]) => {
		this.calls.push({ method: "upsert", ids: vectors.map((vector) => vector.id) });
		if (this.failOn === "upsert") {
			throw new Error("Simulated Vectorize failure");
		}
		if (vectors.length > 1000) {
			throw new Error("An upsert takes at most 1,000 vectors");
		}
		for (const vector of vectors) {
			checkVector(vector);
		}
		for (const vector of vectors) {
			// A copy, so a change the Worker makes afterwards to what it sent doesn't reach the index.
			this.vectors.set(vector.id, structuredClone(vector));
		}
		return { mutationId: crypto.randomUUID() };
	};

	readonly deleteByIds = async (ids: string[]) => {
		this.calls.push({ method: "deleteByIds", ids: [...ids] });
		if (this.failOn === "deleteByIds") {
			throw new Error("Simulated Vectorize failure");
		}
		for (const id of ids) {
			this.vectors.delete(id);
		}
		return { mutationId: crypto.randomUUID() };
	};

	readonly query = async (vector: VectorFloatArray | number[], options: VectorizeQueryOptions = {}): Promise<VectorizeMatches> => {
		this.calls.push({ method: "query", options: structuredClone(options) });
		if (this.failOn === "query") {
			throw new Error("Simulated Vectorize failure");
		}
		checkQuery(vector, options);
		// The docs' defaults: topK 5, returnValues false and returnMetadata "none".
		const { topK = 5, returnValues = false, returnMetadata = "none" } = options;
		const matches = [...this.vectors.values()]
			.map((stored) => ({ stored, score: cosine(vector, stored.values) }))
			// Closest first, as in the docs' examples. Ties go by id, so a test always sees the same order.
			.sort((a, b) => b.score - a.score || (a.stored.id < b.stored.id ? -1 : 1))
			.slice(0, topK)
			.map(({ stored, score }) => ({
				id: stored.id,
				score,
				...(returnValues ? { values: [...stored.values] } : {}),
				...(returnMetadata === "all" && stored.metadata !== undefined ? { metadata: structuredClone(stored.metadata) } : {}),
			}));
		return { count: matches.length, matches };
	};

	/** The vectors of the note at `path`, as the metadata names it, in chunk order. */
	vectorsOf(path: string): VectorizeVector[] {
		return [...this.vectors.values()].filter((vector) => vector.metadata?.path === path).sort((a, b) => Number(a.metadata?.seq) - Number(b.metadata?.seq));
	}
}

/** Refuses what the real index refuses, per Vectorize's documented limits. */
function checkVector(vector: VectorizeVector): void {
	if (new TextEncoder().encode(vector.id).byteLength > 64) {
		throw new Error(`The id ${vector.id} is over 64 bytes`);
	}
	if (vector.values.length !== DIMENSIONS) {
		throw new Error(`The index takes ${DIMENSIONS} numbers per vector, and got ${vector.values.length}`);
	}
	if (new TextEncoder().encode(JSON.stringify(vector.metadata ?? {})).byteLength > 10 * 1024) {
		throw new Error(`The metadata of ${vector.id} is over 10 KiB`);
	}
}

/** Refuses a query outside what Vectorize's docs describe for a V2 index, and one this fake doesn't model. */
function checkQuery(vector: ArrayLike<number>, options: VectorizeQueryOptions): void {
	if (vector.length !== DIMENSIONS) {
		throw new Error(`The index takes ${DIMENSIONS} numbers per vector, and got ${vector.length}`);
	}
	const { topK = 5, returnValues = false, returnMetadata = "none" } = options;
	// The docs describe a boolean only for the old indexes: "For legacy Vectorize (V1) indexes, topK
	// is limited to 20, and the returnMetadata is a boolean field." A real V2 index may still take
	// one: the generated type allows it, and workerd's binding turns true into "all" and false into
	// "none" "for backward compatibility". This fake refuses it, so the Worker uses only what the V2
	// docs describe.
	if (typeof returnMetadata === "boolean") {
		throw new Error('Use returnMetadata "all", "indexed" or "none": the docs describe a boolean only for V1 indexes');
	}
	// Not modeled here. A test that needs one of them fails, instead of passing with a made-up answer.
	if (returnMetadata === "indexed" || options.namespace !== undefined || options.filter !== undefined) {
		throw new Error("This fake doesn't model metadata indexes, namespaces or filters");
	}
	// The docs: topK goes up to 100, but "for a query operation with returnValues set to true or
	// returnMetadata set to all, topK is limited to a maximum value of 50". They don't say whether a
	// larger topK fails or gets cut down, nor what 0 does; this fake fails, so the Worker can't depend
	// on either.
	const maxTopK = returnValues || returnMetadata === "all" ? 50 : 100;
	if (!Number.isInteger(topK) || topK < 1 || topK > maxTopK) {
		throw new Error(`topK must be a whole number from 1 to ${maxTopK} for this query, and got ${topK}`);
	}
}

/** The cosine similarity of two vectors, the index's metric: 1 for the same direction, -1 for the opposite. */
function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
	let dot = 0;
	let lengthA = 0;
	let lengthB = 0;
	for (let position = 0; position < a.length; position++) {
		dot += a[position] * b[position];
		lengthA += a[position] * a[position];
		lengthB += b[position] * b[position];
	}
	// A vector of zeros has no direction, so it's close to nothing.
	return lengthA === 0 || lengthB === 0 ? 0 : dot / Math.sqrt(lengthA * lengthB);
}
