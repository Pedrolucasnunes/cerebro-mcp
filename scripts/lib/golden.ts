/**
 * The golden set (spec §11.1): one JSON object per line of ~/.config/cerebro/golden.jsonl. It lives
 * outside the repo because its questions are my own, so nothing here ever prints one: an error names
 * the line and the field instead.
 */

/** One case of the golden set. */
export interface GoldenCase {
	/** Its line in the file, counted from 1 as an editor counts them, so a message can name the case. */
	line: number;
	/** The question, in my own words. */
	query: string;
	/** The notes that answer it. Search finding any of them is a hit (spec §11.1). */
	expected: string[];
	/** The kind of question, such as "meaning" or "exact", for the numbers per kind. */
	kind: string;
}

/** A problem with the golden set's file. Its message names a line and a field, never a question. */
export class GoldenError extends Error {}

/** The cases in the text of golden.jsonl. Blank lines are skipped, and still counted. */
export function parseGolden(text: string): GoldenCase[] {
	const cases: GoldenCase[] = [];
	// A file saved on Windows may start with a byte order mark and end its lines with \r\n.
	const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
	lines.forEach((raw, index) => {
		if (raw.trim() !== "") {
			cases.push(parseCase(raw, index + 1));
		}
	});
	if (cases.length === 0) {
		throw new GoldenError("The golden set has no cases.");
	}
	return cases;
}

/** The case on line `line`, whose text is `raw`. */
function parseCase(raw: string, line: number): GoldenCase {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		// Not JSON.parse's own message: it quotes the text around the problem, and that's a question.
		throw new GoldenError(`Line ${line} isn't valid JSON.`);
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new GoldenError(`Line ${line} isn't a JSON object.`);
	}

	// Any other field is ignored, so a case can carry a note about why it's there.
	const { query, expected, kind } = value as Record<string, unknown>;
	if (!isText(query)) {
		throw new GoldenError(`Line ${line}: "query" must be a non-empty text.`);
	}
	// One path, or a list of them when more than one note answers the question (spec §11.1).
	const paths: unknown = typeof expected === "string" ? [expected] : expected;
	if (!Array.isArray(paths) || paths.length === 0 || !paths.every(isText)) {
		throw new GoldenError(`Line ${line}: "expected" must be a note's path, or a non-empty list of paths.`);
	}
	if (!isText(kind)) {
		throw new GoldenError(`Line ${line}: "kind" must be a non-empty text, such as "meaning" or "exact".`);
	}
	// The table's total row is "All", so a kind of that name would print two rows by that name.
	if (kind === "All") {
		throw new GoldenError(`Line ${line}: "kind" can't be "All", the name of the table's total row.`);
	}
	return { line, query, expected: [...paths], kind };
}

/** Whether `value` is a text with something other than spaces in it. */
function isText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}
