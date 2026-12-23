/**
 * The search eval (spec §11.1): runs the golden set through search_notes on the live server, and
 * scores each case by where its expected notes come back.
 */
import type { Client } from "@modelcontextprotocol/client";
import type { GoldenCase } from "./golden.ts";
import { isMeasurementIdea } from "./marker.ts";
import { listNotes, messageOf, searchPaths } from "./tools.ts";

/** recall@5: a case is a hit when one of its notes is among the first 5 results (spec §11.1). */
export const TOP = 5;

/** How a case did. */
export interface Score {
	/** Whether one of its expected notes came back among the first TOP. */
	hit: boolean;
	/** 1 over the position of the first result that's an expected note; 0 for a miss. MRR is its mean. */
	reciprocalRank: number;
}

/** A case of the golden set, the paths search returned for it, closest first, and its score. */
export interface CaseResult extends Score {
	golden: GoldenCase;
	paths: string[];
}

/** The numbers for one kind of question, or for all of them. */
export interface KindSummary {
	kind: string;
	cases: number;
	/** The share of cases that were hits, from 0 to 1. */
	recall: number;
	/** The mean reciprocal rank, from 0 to 1. */
	mrr: number;
}

/**
 * The score of a case that expects any of `expected` when search returned `paths`. The rank is that
 * of the first result, from the top, that is one of them: with expected [a, b] and results [b, x, a],
 * b sets it at 1 (spec §11.1).
 */
export function scoreCase(expected: readonly string[], paths: readonly string[]): Score {
	const position = paths.slice(0, TOP).findIndex((path) => expected.includes(path));
	return position === -1 ? { hit: false, reciprocalRank: 0 } : { hit: true, reciprocalRank: 1 / (position + 1) };
}

/** recall@5 and MRR for each kind, in alphabetical order, and then for all the cases ("All"). */
export function summarize(results: readonly CaseResult[]): KindSummary[] {
	const kinds = [...new Set(results.map((result) => result.golden.kind))].sort();
	return [...kinds.map((kind) => summaryOf(kind, results.filter((result) => result.golden.kind === kind))), summaryOf("All", results)];
}

/**
 * The summary as a Markdown table, ready for spec §11.1: numbers only, never a question. The kinds
 * are in code style, as the spec's table has them.
 */
export function formatSummary(rows: readonly KindSummary[]): string {
	const lines = ["| Kind | Cases | recall@5 | MRR |", "|---|---|---|---|"];
	for (const { kind, cases, recall, mrr } of rows) {
		const name = kind === "All" ? kind : `\`${kind}\``;
		lines.push(`| ${name} | ${cases} | ${recall.toFixed(2)} | ${mrr.toFixed(2)} |`);
	}
	return lines.join("\n");
}

/**
 * Runs `cases` through search_notes, one at a time, and gives each one's result. It stops, with a
 * message that names lines and paths but never a question:
 * - before the first search, while an idea from measure.ts is in the notes, or when an expected path
 *   isn't a note (a typo would count as a miss forever);
 * - at a search that fails, since nothing tries again (CLAUDE.md, rule 6);
 * - at a search that returns an idea from measure.ts, which is still in search for minutes after
 *   it's deleted (spec §3). So no eval number ever counts one.
 */
export async function runEval(client: Client, cases: readonly GoldenCase[]): Promise<CaseResult[]> {
	// The client checks each result against search_notes' outputSchema only once it has the tools (ADR 013).
	await client.listTools();

	const notes = new Set(await listNotes(client));
	const ideas = [...notes].filter(isMeasurementIdea);
	if (ideas.length > 0) {
		throw new Error(
			`A measurement idea is in the notes (${ideas.join(", ")}). If measure.ts is running, let it finish. If it stopped before cleaning up, delete the idea in the app, or run measure.ts again, which deletes it before it measures. Then run the eval.`,
		);
	}
	const missing = cases.flatMap((golden) => golden.expected.filter((path) => !notes.has(path)).map((path) => `Line ${golden.line} expects ${path}, which isn't a note.`));
	if (missing.length > 0) {
		throw new Error(`${missing.join("\n")}\nFix the golden set: a path that isn't a note would count as a miss forever.`);
	}

	const results: CaseResult[] = [];
	for (const golden of cases) {
		let paths: string[];
		try {
			paths = await searchPaths(client, golden.query, TOP);
		} catch (error) {
			throw new Error(`Line ${golden.line}: search_notes failed: ${messageOf(error)}`);
		}
		const idea = paths.find(isMeasurementIdea);
		if (idea !== undefined) {
			throw new Error(
				`A measurement idea is still in search (${idea}): Vectorize takes minutes to drop a deleted note (spec §3). Wait a few minutes, then run the eval again. If it's still there after 15 minutes, spec §10 ("A measurement idea deleted right after its save") says how to remove it.`,
			);
		}
		results.push({ golden, paths, ...scoreCase(golden.expected, paths) });
	}
	return results;
}

/** The numbers for `results`, which are all of kind `kind`, or all the cases for "All". */
function summaryOf(kind: string, results: readonly CaseResult[]): KindSummary {
	const hits = results.filter((result) => result.hit).length;
	const ranks = results.reduce((sum, result) => sum + result.reciprocalRank, 0);
	return { kind, cases: results.length, recall: hits / results.length, mrr: ranks / results.length };
}
