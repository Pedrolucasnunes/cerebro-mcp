import { describe, expect, it } from "vitest";
import { bestPerNote } from "../src/search";

/** A match as Vectorize returns it with all the metadata: what the indexer writes (spec §4.2). */
function match(path: string, seq: number, score: number, heading = `Seção ${seq}`): VectorizeMatch {
	return { id: `${path}:${seq}`, score, metadata: { path, seq, heading, text: `Trecho ${seq} de ${path}` } };
}

// Search asks Vectorize for the closest passages and keeps each note's best one (spec §5.4, ADR 012).
describe("bestPerNote", () => {
	it("keeps each note's best passage, with its heading, score and text", () => {
		const results = bestPerNote([match("a.md", 0, 0.5), match("a.md", 1, 0.8), match("b.md", 0, 0.6)], 5);

		expect(results).toEqual([
			{ path: "a.md", heading: "Seção 1", score: 0.8, text: "Trecho 1 de a.md" },
			{ path: "b.md", heading: "Seção 0", score: 0.6, text: "Trecho 0 de b.md" },
		]);
	});

	// Vectorize's docs don't say the matches come closest first, so the order they come in can't matter.
	it("orders the notes by their best score, whatever order the matches came in", () => {
		const results = bestPerNote([match("c.md", 0, 0.2), match("a.md", 0, 0.4), match("b.md", 0, 0.9), match("c.md", 1, 0.7)], 5);

		expect(results.map((note) => note.path)).toEqual(["b.md", "c.md", "a.md"]);
	});

	it("orders notes with the same score by path", () => {
		const results = bestPerNote([match("b.md", 0, 0.5), match("a.md", 0, 0.5)], 5);

		expect(results.map((note) => note.path)).toEqual(["a.md", "b.md"]);
	});

	it("returns the `limit` closest notes", () => {
		const matches = ["a", "b", "c", "d"].map((name, position) => match(`${name}.md`, 0, 0.9 - position / 10));

		expect(bestPerNote(matches, 2).map((note) => note.path)).toEqual(["a.md", "b.md"]);
	});

	it("returns fewer notes than `limit` when the matches come from fewer notes", () => {
		const matches = [...[0, 1, 2, 3].map((seq) => match("longa.md", seq, 0.9 - seq / 10)), match("outra.md", 0, 0.3)];

		expect(bestPerNote(matches, 5).map((note) => note.path)).toEqual(["longa.md", "outra.md"]);
	});

	// spec §4.3: "A heading with no text (`##` alone) still starts a section, and its chunks' heading is empty."
	it("keeps an empty heading", () => {
		expect(bestPerNote([match("a.md", 0, 0.5, "")], 5)).toEqual([{ path: "a.md", heading: "", score: 0.5, text: "Trecho 0 de a.md" }]);
	});

	// Only a vector put in the index by hand would lack them.
	it("leaves out a match whose metadata lacks a path, heading or text", () => {
		const matches: VectorizeMatch[] = [
			{ id: "sem-metadata", score: 0.99 },
			{ id: "sem-path", score: 0.98, metadata: { seq: 0, heading: "H", text: "T" } },
			{ id: "path-que-nao-e-texto", score: 0.97, metadata: { path: 42, seq: 0, heading: "H", text: "T" } },
			{ id: "sem-texto", score: 0.96, metadata: { path: "b.md", seq: 0, heading: "H" } },
			{ id: "sem-heading", score: 0.95, metadata: { path: "c.md", seq: 0, text: "T" } },
			match("a.md", 0, 0.5),
		];

		expect(bestPerNote(matches, 5).map((note) => note.path)).toEqual(["a.md"]);
	});

	it("returns no notes for no matches", () => {
		expect(bestPerNote([], 5)).toEqual([]);
	});
});
