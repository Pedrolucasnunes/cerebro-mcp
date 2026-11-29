import { describe, expect, it } from "vitest";
import { readProblem, writeProblem } from "../src/paths";

// Reads accept every note list_notes can show (spec §3, ADR 009): Git allows any of these names.
describe("the read rules", () => {
	it.each([
		["a note in a folder", "decisoes/aprovaoab.md"],
		["a note at the top", "README.md"],
		["spaces and accents", "estudos/dúvidas de ação.md"],
		["a question mark", "ideias/e agora?.md"],
		["a hash", "projetos/c# básico.md"],
		["a percent sign", "ideias/100% certo.md"],
		["what looks like an escape", "ideias/a%20b.md"],
		["more than 200 characters", `estudos/${"a".repeat(240)}.md`],
		["a backslash", "notas\\windows.md"],
		["a control character", "notas/sino\u0007.md"],
	])("accept %s", (_case, path) => {
		expect(readProblem(path)).toBeUndefined();
	});

	it.each([
		["an empty path", "", "note"],
		["a file that isn't Markdown", "imagens/diagrama.png", "note"],
		["a folder", "decisoes", "note"],
		["Obsidian's trash", ".trash/ideia-velha.md", "note"],
		["Obsidian's settings", ".obsidian/templates/diaria.md", "note"],
		["a hidden file", "projetos/.rascunho.md", "note"],
		["a step up out of the repo", "../segredos.md", "note"],
		["a dot folder", "./nota.md", "note"],
		["a leading slash", "/decisoes/aprovaoab.md", "relative"],
		["an empty folder name", "decisoes//aprovaoab.md", "empty"],
	])("refuse %s", (_case, path, reason) => {
		expect(readProblem(path)).toContain(reason);
	});
});

// Writes add a length limit and refuse names that are trouble outside Git (spec §3).
describe("the write rules", () => {
	it.each([
		["a note in a folder", "decisoes/aprovaoab.md"],
		["spaces and accents", "estudos/dúvidas de ação.md"],
		["a question mark", "ideias/e agora?.md"],
		["exactly 200 characters", `estudos/${"a".repeat(189)}.md`],
		// Characters, not bytes: "ç" takes 2 bytes in UTF-8, and an emoji takes 4.
		["200 accented characters", `estudos/${"ç".repeat(189)}.md`],
		["200 characters with emoji", `estudos/${"😀".repeat(189)}.md`],
	])("accept %s", (_case, path) => {
		expect(writeProblem(path)).toBeUndefined();
	});

	it.each([
		["Obsidian's trash", ".trash/ideia-velha.md", "note"],
		["a file that isn't Markdown", "imagens/diagrama.png", "note"],
		["a leading slash", "/decisoes/aprovaoab.md", "relative"],
		["an empty folder name", "decisoes//aprovaoab.md", "empty"],
		["201 characters", `estudos/${"a".repeat(190)}.md`, "200"],
		["a backslash", "notas\\windows.md", "backslash"],
		["a bell character", "notas/sino\u0007.md", "control"],
		["a line break", "notas/linha\nnova.md", "control"],
		["a tab", "notas/com\ttab.md", "control"],
		// DEL is a control character too, past the first 32.
		["a delete character", "notas/apagar\u007f.md", "control"],
	])("refuse %s", (_case, path, reason) => {
		expect(writeProblem(path)).toContain(reason);
	});
});
