import { beforeEach, describe, expect, it } from "vitest";
import { DIMENSIONS, QUERY_VECTOR, vectorScoring } from "./helpers/fake-ai";
import { FakeVectorize } from "./helpers/fake-vectorize";

// The search tests trust the fake to answer a query the way Vectorize's docs say a V2 index does
// (spec §5.4). These pin that behavior, so it can be checked against the docs in one place.
describe("the fake Vectorize, asked for the closest vectors", () => {
	let vectorize: FakeVectorize;

	beforeEach(async () => {
		vectorize = new FakeVectorize();
		// Six vectors, from close to the query to far from it, stored out of order.
		const scores = [0.5, 0.9, 0.1, 0.7, 0.3, 0.2];
		await vectorize.upsert(scores.map((score) => ({ id: `id-${score}`, values: vectorScoring(score), metadata: { path: `nota-${score}.md` } })));
	});

	it("returns the 5 closest by default, closest first, with only their ids and scores", async () => {
		const { count, matches } = await vectorize.query(QUERY_VECTOR);

		expect(count).toBe(5);
		expect(matches.map((match) => match.id)).toEqual(["id-0.9", "id-0.7", "id-0.5", "id-0.3", "id-0.2"]);
		expect(matches[0]?.score).toBeCloseTo(0.9);
		expect(Object.keys(matches[0] ?? {}).sort()).toEqual(["id", "score"]);
	});

	it("adds the metadata when asked for all of it, and the values when asked for them", async () => {
		const { matches } = await vectorize.query(QUERY_VECTOR, { topK: 1, returnMetadata: "all", returnValues: true });

		expect(matches).toEqual([{ id: "id-0.9", score: expect.closeTo(0.9), metadata: { path: "nota-0.9.md" }, values: vectorScoring(0.9) }]);
	});

	// The docs: topK goes up to 100, but "for a query operation with returnValues set to true or
	// returnMetadata set to all, topK is limited to a maximum value of 50".
	it("takes topK up to 50 with the metadata or the values, and up to 100 without them", async () => {
		await expect(vectorize.query(QUERY_VECTOR, { topK: 50, returnMetadata: "all" })).resolves.toMatchObject({ count: 6 });
		await expect(vectorize.query(QUERY_VECTOR, { topK: 100 })).resolves.toMatchObject({ count: 6 });

		await expect(vectorize.query(QUERY_VECTOR, { topK: 51, returnMetadata: "all" })).rejects.toThrow("from 1 to 50");
		await expect(vectorize.query(QUERY_VECTOR, { topK: 51, returnValues: true })).rejects.toThrow("from 1 to 50");
		await expect(vectorize.query(QUERY_VECTOR, { topK: 101 })).rejects.toThrow("from 1 to 100");
	});

	it("refuses a returnMetadata of true or false, which the docs describe only for V1 indexes", async () => {
		await expect(vectorize.query(QUERY_VECTOR, { returnMetadata: true })).rejects.toThrow("V1");
		await expect(vectorize.query(QUERY_VECTOR, { returnMetadata: false })).rejects.toThrow("V1");
	});

	it("refuses what it doesn't model: metadata indexes, namespaces and filters", async () => {
		await expect(vectorize.query(QUERY_VECTOR, { returnMetadata: "indexed" })).rejects.toThrow("doesn't model");
		await expect(vectorize.query(QUERY_VECTOR, { namespace: "notas" })).rejects.toThrow("doesn't model");
		await expect(vectorize.query(QUERY_VECTOR, { filter: { path: "nota-0.9.md" } })).rejects.toThrow("doesn't model");
	});

	it("refuses a query vector without the index's 1024 numbers", async () => {
		await expect(vectorize.query(QUERY_VECTOR.slice(0, DIMENSIONS - 1))).rejects.toThrow(`${DIMENSIONS} numbers`);
	});

	it("fails every query while failOn is query, and still records it", async () => {
		vectorize.failOn = "query";

		await expect(vectorize.query(QUERY_VECTOR, { topK: 3 })).rejects.toThrow("Simulated Vectorize failure");
		expect(vectorize.calls.at(-1)).toEqual({ method: "query", options: { topK: 3 } });
	});
});
