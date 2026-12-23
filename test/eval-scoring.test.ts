import { describe, expect, it } from "vitest";
import { type CaseResult, formatSummary, scoreCase, summarize } from "../scripts/lib/eval.ts";
import type { GoldenCase } from "../scripts/lib/golden.ts";

describe("scoreCase", () => {
	it("is a hit with a reciprocal rank of 1 when the expected note comes first", () => {
		expect(scoreCase(["a.md"], ["a.md", "x.md"])).toEqual({ hit: true, reciprocalRank: 1 });
	});

	it.each([
		[1, 1],
		[2, 1 / 2],
		[3, 1 / 3],
		[4, 1 / 4],
		[5, 1 / 5],
	])("gives a reciprocal rank of 1/%i to a note in that position", (position, rank) => {
		const paths = ["x1.md", "x2.md", "x3.md", "x4.md", "x5.md"];
		paths[position - 1] = "a.md";

		expect(scoreCase(["a.md"], paths)).toEqual({ hit: true, reciprocalRank: rank });
	});

	it("is a miss, with a reciprocal rank of 0, when the expected note isn't among the results", () => {
		expect(scoreCase(["a.md"], ["x.md", "y.md"])).toEqual({ hit: false, reciprocalRank: 0 });
	});

	// recall@5 (spec §11.1): only the first five results count, even if more came back.
	it("counts only the first five results", () => {
		expect(scoreCase(["a.md"], ["x1.md", "x2.md", "x3.md", "x4.md", "x5.md", "a.md"])).toEqual({ hit: false, reciprocalRank: 0 });
	});

	// With a list, any of its paths is a hit, and the rank is that of the first result that is one of
	// them, whatever its place in the list (spec §11.1).
	it("with a list, is a hit for any of its paths, ranked by the first result that is one of them", () => {
		expect(scoreCase(["a.md", "b.md"], ["b.md", "x.md", "a.md"])).toEqual({ hit: true, reciprocalRank: 1 });
		expect(scoreCase(["a.md", "b.md"], ["x.md", "a.md", "b.md"])).toEqual({ hit: true, reciprocalRank: 1 / 2 });
		expect(scoreCase(["a.md", "b.md"], ["x.md", "y.md"])).toEqual({ hit: false, reciprocalRank: 0 });
	});
});

describe("summarize", () => {
	function result(kind: string, hit: boolean, reciprocalRank: number): CaseResult {
		const golden: GoldenCase = { line: 1, query: "uma pergunta", expected: ["a.md"], kind };
		return { golden, paths: [], hit, reciprocalRank };
	}

	it("gives recall@5 and MRR per kind, in alphabetical order, and then for all cases", () => {
		const rows = summarize([result("meaning", true, 1), result("exact", false, 0), result("meaning", true, 1 / 2), result("exact", true, 1 / 4)]);

		expect(rows).toEqual([
			{ kind: "exact", cases: 2, recall: 1 / 2, mrr: 1 / 8 },
			{ kind: "meaning", cases: 2, recall: 1, mrr: 3 / 4 },
			{ kind: "All", cases: 4, recall: 3 / 4, mrr: (1 + 0 + 1 / 2 + 1 / 4) / 4 },
		]);
	});

	// The table goes into spec §11.1 as it is: numbers only, never a question.
	it("prints them as a Markdown table, with two decimals", () => {
		const table = formatSummary([
			{ kind: "exact", cases: 3, recall: 2 / 3, mrr: 0.5 },
			{ kind: "All", cases: 3, recall: 2 / 3, mrr: 0.5 },
		]);

		expect(table).toBe(["| Kind | Cases | recall@5 | MRR |", "|---|---|---|---|", "| `exact` | 3 | 0.67 | 0.50 |", "| All | 3 | 0.67 | 0.50 |"].join("\n"));
	});
});
