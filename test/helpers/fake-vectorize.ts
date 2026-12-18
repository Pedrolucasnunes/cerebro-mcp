/**
 * An in-memory stand-in for the Vectorize binding (`env.VECTORS`), for the calls the Worker makes to
 * keep the index in step: `upsert` and `deleteByIds`. Tests put it in the env they hand the Worker.
 *
 * It behaves like the real index where the Worker depends on it: an upsert replaces a vector whole,
 * values and metadata; a delete of an id that isn't there is no error; and like the docs' limits, it
 * refuses a vector without the index's 1024 numbers, an id over 64 bytes, metadata over 10 KiB and a
 * batch over 1,000 vectors. Both calls answer `{ mutationId }`, as the binding of an index made with
 * `wrangler vectorize create` does. The real index applies a change later, minutes later in PR 3's
 * manual test (spec §3); this one at once.
 */
import { DIMENSIONS } from "./fake-ai";

export class FakeVectorize {
	/** The index: each vector by its id. */
	readonly vectors = new Map<string, VectorizeVector>();
	/** Every call the Worker made, in order, with the ids it named. */
	readonly calls: { method: "upsert" | "deleteByIds"; ids: string[] }[] = [];
	/** When set, every call to that method fails, as during an outage. */
	failOn: "upsert" | "deleteByIds" | undefined;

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
