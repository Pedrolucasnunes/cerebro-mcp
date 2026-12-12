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
		["a colon, which Windows refuses", "reunioes/Reunião: plano.md"],
		["a name Windows reserves", "projetos/con.md"],
		["a COM¹ folder, which writes refuse", "com¹/nota.md"],
		["a git~1 folder, which writes refuse", "git~1/nota.md"],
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
		// Windows takes all of these: Git for Windows 2.50.1 checked each one out (ADR 009).
		["a hash, a percent sign, brackets and a caret", "ideias/c# 100% [rascunho] ^v2.md"],
		["a name that only starts like a reserved one", "projetos/console.md"],
		["COM10, which Windows doesn't reserve", "projetos/com10.md"],
		["COM0, which Git for Windows checks out", "projetos/com0.md"],
		["COM0 as a folder", "com0/nota.md"],
		["a superscript digit in a file name", "projetos/com¹.md"],
		["COM², in uppercase", "projetos/COM².md"],
		["LPT³ at the top", "lpt³.md"],
		["a superscript name with another extension", "ideias/com¹.old.md"],
		["a folder that only starts with a superscript name", "com¹.old/nota.md"],
		["a folder that only ends with a superscript name", "xcom¹/nota.md"],
		["a folder with another superscript digit", "com⁴/nota.md"],
		["git~1 in a file name", "ideias/git~1.md"],
		["a folder that only looks like git~1", "git~2/nota.md"],
		["a folder that only ends with git~1", "xgit~1/nota.md"],
		["CONIN without its $", "projetos/conin.md"],
		["CONOUT without its $", "projetos/conout.md"],
		["LPT10", "projetos/lpt10.md"],
		["LPT0 with a letter after it", "projetos/lpt0x.md"],
		["CONIN$ with a letter after it", "projetos/conin$x.md"],
		["a reserved name inside a longer one", "estudos/nulo.md"],
		["a reserved name at the end of a longer one", "projetos/falcon.md"],
		["a space before the extension", "ideias/nota .md"],
		["exactly 200 characters", `estudos/${"a".repeat(189)}.md`],
		// Characters, not bytes: "ç" takes 2 bytes in UTF-8, and an emoji takes 4.
		["200 accented characters", `estudos/${"ç".repeat(189)}.md`],
		// The rule counts characters, but Windows can't check this one out: a name over 255 UTF-16 units (spec §10).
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

	// The notes are also checked out on Windows, and Git for Windows refuses to create these names,
	// which stops a `git pull` (spec §3). Git for Windows 2.50.1 refused each one (ADR 009).
	it.each([
		["a question mark", "estudos/Por que Workers?.md"],
		["a colon", "reunioes/Reunião: plano.md"],
		["double quotes", 'ideias/o "plano".md'],
		["an asterisk", "ideias/a*b.md"],
		["a less-than sign", "ideias/a<b.md"],
		["a greater-than sign", "ideias/a>b.md"],
		["a vertical bar", "ideias/a|b.md"],
		["a folder that ends in a dot", "versoes/v1./nota.md"],
		["a folder that ends in a space", "ideias /nota.md"],
		["CON", "projetos/CON.md"],
		["con, in lowercase", "projetos/con.md"],
		["Aux, in mixed case", "projetos/Aux.md"],
		["NUL, with two extensions", "projetos/nul.old.md"],
		["PRN", "prn.md"],
		["COM1", "com1.md"],
		["COM9", "com9.md"],
		["LPT1", "lpt1.md"],
		["LPT9", "LPT9.md"],
		["a reserved folder", "con/nota.md"],
		["a reserved folder below the top", "ideias/con/nota.md"],
		["a reserved name, then a space", "con .md"],
		["a reserved name, then two spaces", "com1  .md"],
		["LPT0", "lpt0.md"],
		["LPT0, in uppercase", "projetos/LPT0.md"],
		["LPT0, with another extension", "lpt0.old.md"],
		["LPT0, then a space", "lpt0 .md"],
		["an LPT0 folder", "lpt0/nota.md"],
		["CONIN$", "conin$.md"],
		["CONIN$, in uppercase", "projetos/CONIN$.md"],
		["CONIN$, with another extension", "Conin$.old.md"],
		["CONIN$, then a space", "conin$ .md"],
		["a CONIN$ folder", "conin$/nota.md"],
		["CONOUT$", "conout$.md"],
		["CONOUT$, in uppercase", "projetos/CONOUT$.md"],
		["CONOUT$, with another extension", "conout$.old.md"],
		["CONOUT$, then a space", "conout$ .md"],
		["a CONOUT$ folder", "conout$/nota.md"],
		// Windows itself refused these folders, only at the top of the repo. The rule refuses them at
		// any level on purpose: simpler to explain, and it costs nothing (ADR 009).
		["a COM¹ folder", "com¹/nota.md"],
		["a COM² folder", "com²/nota.md"],
		["a COM³ folder", "com³/nota.md"],
		["an LPT¹ folder", "lpt¹/nota.md"],
		["an LPT² folder", "lpt²/nota.md"],
		["an LPT³ folder", "lpt³/nota.md"],
		["a COM¹ folder, in uppercase", "COM¹/nota.md"],
		["an Lpt² folder, in mixed case", "Lpt²/nota.md"],
		["a COM¹ folder below the top", "ideias/com¹/nota.md"],
		["an LPT³ folder deeper down", "a/b/LPT³/nota.md"],
		["a COM² folder in the middle", "ideias/com²/x/nota.md"],
		// Git refuses git~1, the short name Windows gives to `.git`, as a folder at any level.
		["a git~1 folder", "git~1/nota.md"],
		["a GIT~1 folder, in uppercase", "GIT~1/nota.md"],
		["a git~1 folder below the top", "ideias/git~1/nota.md"],
	])("refuse %s, under the Windows rule", (_case, path) => {
		expect(writeProblem(path)).toContain("Windows");
	});

	// The model reads the rules in the error and fixes the name on its own, without asking me. A note
	// that already has such a name has no other name to choose: it can only be read or deleted.
	it("say what Windows refuses, ask for another name to create a note, and say an existing one can only be read or deleted", () => {
		const problem = writeProblem("estudos/Por que Workers?.md");

		expect(problem).toContain('< > : " | ? *');
		expect(problem).toContain("end in a space or a dot");
		expect(problem).toContain("CON, PRN, AUX, NUL, COM1 to COM9, LPT0 to LPT9, CONIN$ or CONOUT$");
		expect(problem).toContain("A folder can't be COM¹, COM², COM³, LPT¹, LPT², LPT³ or GIT~1");
		expect(problem).toContain("in any case and with any extension");
		expect(problem).toContain("To create a note, choose another name on your own");
		expect(problem).toContain("A note that already has such a name can be read or deleted, but not changed, through MCP");
	});
});
