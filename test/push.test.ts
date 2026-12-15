import { describe, expect, it } from "vitest";
import { touchedNotes } from "../src/push";

/** A commit as a push event lists it. Only its three lists of paths matter here. */
function commit(changes: { added?: string[]; removed?: string[]; modified?: string[] }) {
	return { added: [], removed: [], modified: [], ...changes };
}

// The push says which notes changed; whether each one is still there is for the branch to say
// (ADR 011). So added, removed and modified all count the same: as touched.
describe("touchedNotes", () => {
	it("lists every note a commit added, removed or modified", () => {
		const notes = touchedNotes([commit({ added: ["ideias/a.md"], removed: ["ideias/b.md"], modified: ["decisoes/c.md"] })]);

		expect(notes).toEqual(["ideias/a.md", "ideias/b.md", "decisoes/c.md"]);
	});

	it("lists a note once, however many commits touched it", () => {
		const notes = touchedNotes([commit({ modified: ["ideias/a.md"] }), commit({ modified: ["ideias/a.md"] })]);

		expect(notes).toEqual(["ideias/a.md"]);
	});

	it("lists a note that one commit added and a later one removed", () => {
		const notes = touchedNotes([commit({ added: ["ideias/a.md"] }), commit({ removed: ["ideias/a.md"] })]);

		expect(notes).toEqual(["ideias/a.md"]);
	});

	// The webhook syncs at most 10 notes per push: the first ones, in this order.
	it("keeps the order in which the notes first appear in the push", () => {
		const notes = touchedNotes([
			commit({ modified: ["projetos/b.md"] }),
			commit({ added: ["ideias/a.md"], modified: ["projetos/b.md"] }),
			commit({ removed: ["estudos/c.md"] }),
		]);

		expect(notes).toEqual(["projetos/b.md", "ideias/a.md", "estudos/c.md"]);
	});

	// The same rule as list_notes (spec §4.1, ADR 009), so the list and the index agree.
	it("leaves out files that aren't notes", () => {
		const notes = touchedNotes([
			commit({ added: [".obsidian/workspace.json", ".trash/velha.md", "imagens/diagrama.png", "ideias/a.md"] }),
		]);

		expect(notes).toEqual(["ideias/a.md"]);
	});

	it("lists nothing for a push with no commits", () => {
		expect(touchedNotes([])).toEqual([]);
	});
});
