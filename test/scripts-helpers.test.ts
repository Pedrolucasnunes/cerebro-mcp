import { describe, expect, it } from "vitest";
import { MEASUREMENT_SLUG, MEASUREMENT_TITLE, isMeasurementIdea } from "../scripts/lib/marker.ts";
import { workerOrigin } from "../scripts/lib/origin.ts";
import { notesFromList, savedPath } from "../scripts/lib/tools.ts";
import { slugify } from "../src/slugs";

describe("isMeasurementIdea", () => {
	it("knows a measurement idea by the slug of its title, after save_idea's date", () => {
		expect(isMeasurementIdea(`ideias/2026-12-22-${MEASUREMENT_SLUG}-k3x9q2-rodada-1.md`)).toBe(true);
		// save_idea's suffix when the name is taken (spec §3).
		expect(isMeasurementIdea(`ideias/2026-12-22-${MEASUREMENT_SLUG}-k3x9q2-rodada-1-2.md`)).toBe(true);
	});

	it.each([
		["another idea", "ideias/2026-12-22-cerebro-no-celular.md"],
		["a note elsewhere with the same name", `estudos/2026-12-22-${MEASUREMENT_SLUG}-k3x9q2-rodada-1.md`],
		["an idea that only mentions it later", `ideias/2026-12-22-sobre-${MEASUREMENT_SLUG}.md`],
		["a name without save_idea's date", `ideias/${MEASUREMENT_SLUG}-k3x9q2-rodada-1.md`],
	])("isn't fooled by %s", (_, path) => {
		expect(isMeasurementIdea(path)).toBe(false);
	});

	// The scripts don't import the Worker's code, so this keeps their copy of the slug honest.
	it("uses the slug the Worker makes of the title", () => {
		expect(slugify(MEASUREMENT_TITLE)).toBe(MEASUREMENT_SLUG);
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
