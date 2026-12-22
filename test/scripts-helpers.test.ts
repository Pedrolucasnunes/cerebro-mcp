import { describe, expect, it } from "vitest";
import {
	MEASUREMENT_SENTENCE,
	MEASUREMENT_SLUG,
	MEASUREMENT_TITLE,
	ideaNote,
	ideaText,
	ideaTitle,
	isMeasurementIdea,
	isUntouchedMeasurementIdea,
	newMeasurementId,
} from "../scripts/lib/marker.ts";
import { workerOrigin } from "../scripts/lib/origin.ts";
import { notesFromList, savedPath } from "../scripts/lib/tools.ts";
import { slugify } from "../src/slugs";

/** Where save_idea puts run 3's idea of measurement c3a9f2 (spec §3). */
const IDEA = `ideias/2026-12-22-${MEASUREMENT_SLUG}-c3a9f2-rodada-3.md`;

describe("isMeasurementIdea", () => {
	it("knows a measurement idea by its path: the title's slug, the measurement's id and the run", () => {
		expect(isMeasurementIdea(IDEA)).toBe(true);
		// save_idea's suffix when the name is taken (spec §3).
		expect(isMeasurementIdea(IDEA.replace(".md", "-2.md"))).toBe(true);
	});

	it.each([
		["another idea", "ideias/2026-12-22-cerebro-no-celular.md"],
		["a note elsewhere with the same name", IDEA.replace("ideias/", "estudos/")],
		["an idea whose title only starts the same", `ideias/2026-12-22-${MEASUREMENT_SLUG}-e-o-eval.md`],
		["an idea that only mentions it later", `ideias/2026-12-22-sobre-${MEASUREMENT_SLUG}-c3a9f2-rodada-3.md`],
		["an id that isn't 6 hex digits", `ideias/2026-12-22-${MEASUREMENT_SLUG}-k3x9q2-rodada-3.md`],
		["a name without save_idea's date", `ideias/${MEASUREMENT_SLUG}-c3a9f2-rodada-3.md`],
	])("isn't fooled by %s", (_, path) => {
		expect(isMeasurementIdea(path)).toBe(false);
	});

	// The scripts don't import the Worker's code, so this keeps their copy of the slug honest.
	it("knows the path save_idea makes of a measurement idea's title", () => {
		expect(slugify(MEASUREMENT_TITLE)).toBe(MEASUREMENT_SLUG);
		const id = newMeasurementId();

		expect(id).toMatch(/^[0-9a-f]{6}$/);
		expect(isMeasurementIdea(`ideias/2026-12-22-${slugify(ideaTitle(id, 10))}.md`)).toBe(true);
	});
});

// The cleanup deletes a note only when this says yes (spec §11.2).
describe("isUntouchedMeasurementIdea", () => {
	it("knows the note measure.ts wrote: its title as a heading, a blank line, then the sentence and the run", () => {
		expect(ideaNote("c3a9f2", 3)).toBe(`# ${ideaTitle("c3a9f2", 3)}\n\n${ideaText("c3a9f2", 3)}\n`);
		expect(ideaText("c3a9f2", 3).startsWith(MEASUREMENT_SENTENCE)).toBe(true);

		expect(isUntouchedMeasurementIdea(IDEA, ideaNote("c3a9f2", 3))).toBe(true);
	});

	it.each([
		["another run's text", IDEA, ideaNote("c3a9f2", 4)],
		["another measurement's text", IDEA, ideaNote("0b1d2e", 3)],
		["a text changed after it was written", IDEA, `${ideaNote("c3a9f2", 3)}\nUma linha a mais.\n`],
		["a note that quotes the sentence", IDEA, `# Sobre a medição\n\n${MEASUREMENT_SENTENCE}\n`],
		["its text at a path that isn't a measurement idea's", "ideias/2026-12-22-cerebro-no-celular.md", ideaNote("c3a9f2", 3)],
	])("isn't fooled by %s", (_, path, text) => {
		expect(isUntouchedMeasurementIdea(path, text)).toBe(false);
	});
});

describe("notesFromList", () => {
	it("reads list_notes' answer as one path per line", () => {
		expect(notesFromList("decisoes/cerebro-mcp.md\nideias/2026-12-22-uma ideia.md\nnota.md")).toEqual([
			"decisoes/cerebro-mcp.md",
			"ideias/2026-12-22-uma ideia.md",
			"nota.md",
		]);
	});

	// list_notes says so in words when nothing matches (spec §3).
	it.each([
		['No note\'s path starts with "ideias/".'],
		["test-owner/test-notes has no notes yet."],
	])("reads %j as no notes", (text) => {
		expect(notesFromList(text)).toEqual([]);
	});
});

// save_idea picks the name, so measure.ts learns the idea's path from the answer (spec §3).
describe("savedPath", () => {
	it.each([
		["Saved: ideias/2026-12-22-uma-ideia.md (commit 0a1b2c3). Search catches up within a couple of minutes.", "ideias/2026-12-22-uma-ideia.md"],
		// The name with save_idea's suffix, when the first one is taken.
		["Saved: ideias/2026-12-22-uma-ideia-2.md (commit 0a1b2c3). Search catches up within a couple of minutes.", "ideias/2026-12-22-uma-ideia-2.md"],
	])("reads the path in %j", (text, path) => {
		expect(savedPath(text)).toBe(path);
	});

	it.each([
		["an error", "Couldn't save the idea as ideias/2026-12-22-uma-ideia.md: GitHub answered 500. Try again in a moment."],
		["another tool's answer", "Deleted: ideias/2026-12-22-uma-ideia.md. Search catches up within a couple of minutes."],
	])("finds no path in %s", (_, text) => {
		expect(savedPath(text)).toBeUndefined();
	});
});

// The same rule as reindex.mjs: the token goes only over HTTPS, or plain HTTP to this computer.
describe("workerOrigin", () => {
	it.each([
		["https://cerebro-mcp.exemplo.workers.dev", "https://cerebro-mcp.exemplo.workers.dev"],
		["https://cerebro-mcp.exemplo.workers.dev/mcp", "https://cerebro-mcp.exemplo.workers.dev"],
		["http://localhost:8787", "http://localhost:8787"],
		["http://127.0.0.1:8787/mcp", "http://127.0.0.1:8787"],
		["http://[::1]:8787", "http://[::1]:8787"],
	])("takes %s as %s", (address, origin) => {
		expect(workerOrigin(address)).toBe(origin);
	});

	it.each([["http://cerebro-mcp.exemplo.workers.dev"], ["ftp://exemplo.com"], ["cerebro-mcp.exemplo.workers.dev"], [""], [undefined]])("refuses %j", (address) => {
		expect(workerOrigin(address)).toBeUndefined();
	});
});
