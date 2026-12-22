import { describe, expect, it } from "vitest";
import { GoldenError, parseGolden } from "../scripts/lib/golden.ts";

// The golden set is private (spec §11.1): these questions are made up for the tests.
describe("parseGolden", () => {
	it("reads one case per line, with one expected path or a list of them", () => {
		const text = [
			'{"query": "o que eu decidi sobre o plano?", "expected": "decisoes/exemplo.md", "kind": "meaning"}',
			'{"query": "XYZ-123", "expected": ["estudos/a.md", "estudos/b.md"], "kind": "exact"}',
		].join("\n");

		expect(parseGolden(text)).toEqual([
			{ line: 1, query: "o que eu decidi sobre o plano?", expected: ["decisoes/exemplo.md"], kind: "meaning" },
			{ line: 2, query: "XYZ-123", expected: ["estudos/a.md", "estudos/b.md"], kind: "exact" },
		]);
	});

	// Errors and misses name a case by its line, so the count has to match what an editor shows.
	it("skips blank lines and keeps counting them, with Windows line endings and a byte order mark too", () => {
		const text = '\uFEFF{"query": "um", "expected": "a.md", "kind": "meaning"}\r\n\r\n  \r\n{"query": "dois", "expected": "b.md", "kind": "exact"}\r\n';

		expect(parseGolden(text).map(({ line, query }) => ({ line, query }))).toEqual([
			{ line: 1, query: "um" },
			{ line: 4, query: "dois" },
		]);
	});

	it("ignores fields it doesn't use", () => {
		const [golden] = parseGolden('{"query": "um", "expected": "a.md", "kind": "meaning", "note": "why this case exists"}');

		expect(golden).toEqual({ line: 1, query: "um", expected: ["a.md"], kind: "meaning" });
	});

	// A message names the line and the field, never the line's text: the questions are private, and an
	// error is the kind of output that gets pasted somewhere to ask for help.
	it.each([
		["a line that isn't JSON", '{"query": "segredo pessoal", "expected": ', /^Line 2 isn't valid JSON\.$/],
		["a line that isn't an object", '["segredo pessoal"]', /^Line 2 isn't a JSON object\.$/],
		["a missing query", '{"expected": "segredo-pessoal.md", "kind": "meaning"}', /^Line 2: "query" must be a non-empty text\.$/],
		["a blank query", '{"query": "   ", "expected": "segredo-pessoal.md", "kind": "meaning"}', /^Line 2: "query" must be a non-empty text\.$/],
		["an expected path that isn't text", '{"query": "segredo pessoal", "expected": 3, "kind": "meaning"}', /^Line 2: "expected" must be/],
		["an empty expected path", '{"query": "segredo pessoal", "expected": "", "kind": "meaning"}', /^Line 2: "expected" must be/],
		["an empty list of paths", '{"query": "segredo pessoal", "expected": [], "kind": "meaning"}', /^Line 2: "expected" must be/],
		["a list with something that isn't a path", '{"query": "segredo pessoal", "expected": ["a.md", 7], "kind": "meaning"}', /^Line 2: "expected" must be/],
		["a missing kind", '{"query": "segredo pessoal", "expected": "a.md"}', /^Line 2: "kind" must be a non-empty text/],
		// The table's total row is named "All": a kind of that name would print a second one.
		["the kind All", '{"query": "segredo pessoal", "expected": "a.md", "kind": "All"}', /^Line 2: "kind" can't be "All"/],
	])("refuses %s, naming the line and the field but not the line's text", (_, line, message) => {
		const text = `{"query": "um", "expected": "a.md", "kind": "meaning"}\n${line}`;

		expect(() => parseGolden(text)).toThrow(GoldenError);
		expect(() => parseGolden(text)).toThrow(message);
		expect(() => parseGolden(text)).not.toThrow(/segredo/);
	});

	it("refuses a file with no cases", () => {
		expect(() => parseGolden("\n  \n")).toThrow(new GoldenError("The golden set has no cases."));
	});
});
