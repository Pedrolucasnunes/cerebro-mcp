import { describe, expect, it } from "vitest";
import { chunkNote, embeddingText } from "../src/chunks";

// Chunking by heading (spec §4.3, ADR 006): notes are organized by headings, and a decision log has
// one heading per decision, so search can return exactly the decision that was asked about.
describe("chunkNote", () => {
	it("makes one chunk per section, under its heading, and skips a section with no text", () => {
		const note =
			"# Decisões: aprovaoab-mcp\n\n## 2026-11-25: v1 sem login\n\nAs provas são públicas.\n\n## 2026-11-26: plano grátis\n\nPara atrair usuários.\n";

		expect(chunkNote("decisoes/aprovaoab-mcp.md", note)).toEqual({
			title: "Decisões: aprovaoab-mcp",
			chunks: [
				{ heading: "2026-11-25: v1 sem login", text: "As provas são públicas." },
				{ heading: "2026-11-26: plano grátis", text: "Para atrair usuários." },
			],
			tooLong: false,
		});
	});

	it("splits at #, ## and ###, but not at ####", () => {
		const note = "## Seção\n\nA.\n\n### Subseção\n\nB.\n\n#### Detalhe\n\nC.\n";

		expect(chunkNote("projetos/x.md", note).chunks).toEqual([
			{ heading: "Seção", text: "A." },
			{ heading: "Subseção", text: "B.\n\n#### Detalhe\n\nC." },
		]);
	});

	it("gives the text before the first heading the note's title as its heading", () => {
		const note = "Antes de tudo.\n\n# Título\n\nDepois.\n";

		expect(chunkNote("projetos/x.md", note)).toEqual({
			title: "Título",
			chunks: [
				{ heading: "Título", text: "Antes de tudo." },
				{ heading: "Título", text: "Depois." },
			],
			tooLong: false,
		});
	});

	it("takes the title from the first # heading, wherever it is", () => {
		const note = "## Primeiro\n\nA.\n\n# Título\n\nB.\n\n# Outro\n\nC.\n";

		expect(chunkNote("projetos/x.md", note).title).toBe("Título");
	});

	it("takes the title from the file name, without .md, when there's no # heading", () => {
		const note = "## Domínios\n\nQuatro.\n";

		expect(chunkNote("estudos/aws/cloud-practitioner.md", note).title).toBe("cloud-practitioner");
	});

	// A heading needs a space after its #s (CommonMark), and Obsidian's tags have none.
	it("doesn't take an Obsidian tag for a heading", () => {
		const note = "## Ideias\n\n#projeto #cerebro\nTexto.\n";

		expect(chunkNote("ideias/x.md", note).chunks).toEqual([{ heading: "Ideias", text: "#projeto #cerebro\nTexto." }]);
	});

	// A "#" line in a code block is code, such as a shell comment, not a heading.
	it("doesn't split at a # line inside a code block, fenced with ``` or ~~~", () => {
		const block = "```bash\n# instala as dependências\nnpm install\n```\n\nE depois:\n\n~~~\n## não é título\n~~~";

		expect(chunkNote("estudos/x.md", `## Comandos\n\n${block}\n`).chunks).toEqual([{ heading: "Comandos", text: block }]);
	});

	// A ``` fence can't have another ` on its line (CommonMark), so ```x``` is inline code. Taken for a
	// code block, it would hide every heading after it.
	it("doesn't take inline code at the start of a line for a code block", () => {
		expect(chunkNote("estudos/x.md", "## A\n\n```x``` é código\n\n## B\n\nTexto B.\n").chunks).toEqual([
			{ heading: "A", text: "```x``` é código" },
			{ heading: "B", text: "Texto B." },
		]);
	});

	// As in CommonMark, a code block that nothing closes runs to the end of the note.
	it("treats the rest of the note as code when a code block is never closed", () => {
		const rest = "```\n# não é título\n\n## Nem este\n\nTexto.";

		expect(chunkNote("estudos/x.md", `## A\n\n${rest}\n`).chunks).toEqual([{ heading: "A", text: rest }]);
	});

	// ``` doesn't close a block opened with ````, and ~~~~ doesn't close one opened with ```.
	it("closes a code block only with the same character, at least as many times", () => {
		const block = "````\n```\n# código\n~~~~\n````";

		expect(chunkNote("estudos/x.md", `## A\n\n${block}\n\n## B\n\nTexto.\n`).chunks).toEqual([
			{ heading: "A", text: block },
			{ heading: "B", text: "Texto." },
		]);
	});

	// Up to 3 spaces before the #s still make a heading; with 4, the line is code (CommonMark).
	it("splits at a heading indented up to 3 spaces, but not at one indented 4", () => {
		expect(chunkNote("projetos/x.md", "   ## Três\n\nA.\n\n    ## Quatro\n\nB.\n").chunks).toEqual([
			{ heading: "Três", text: "A.\n\n    ## Quatro\n\nB." },
		]);
	});

	it("doesn't split at a Setext heading, a line underlined with === or ---", () => {
		const text = "Título\n===\n\nSubtítulo\n---\n\nTexto.";

		expect(chunkNote("projetos/x.md", `## A\n\n${text}\n`).chunks).toEqual([{ heading: "A", text }]);
	});

	it("drops a heading's closing #s", () => {
		expect(chunkNote("projetos/x.md", "## Seção ##\n\nTexto.\n").chunks).toEqual([{ heading: "Seção", text: "Texto." }]);
	});

	// A heading with no text (a # or ## alone) still starts a section, but there's no title to take
	// from it (spec §4.3).
	it("starts a section at a heading with no text, and doesn't take it for the title", () => {
		expect(chunkNote("projetos/x.md", "#\n\nA.\n\n# Título\n\n##\n\nB.\n")).toEqual({
			title: "Título",
			chunks: [
				{ heading: "", text: "A." },
				{ heading: "", text: "B." },
			],
			tooLong: false,
		});
	});

	// Only \n (or \r\n) ends a line, so a line separator (U+2028) is a character of the heading like
	// any other.
	it("keeps a heading that contains a line separator (U+2028)", () => {
		expect(chunkNote("projetos/x.md", "## A\u2028B\n\nTexto.\n").chunks).toEqual([{ heading: "A\u2028B", text: "Texto." }]);
	});

	// Notes are also edited on Windows, where a line can end in \r\n.
	it("reads Windows line endings", () => {
		expect(chunkNote("projetos/x.md", "## Seção\r\n\r\nTexto.\r\n").chunks).toEqual([{ heading: "Seção", text: "Texto." }]);
	});

	// Some Windows editors start a UTF-8 file with a byte-order mark (U+FEFF): an invisible marker of
	// the encoding, not text, so the line it starts is still the note's heading.
	it("reads the heading on the first line of a note saved with a byte-order mark", () => {
		expect(chunkNote("ideias/x.md", "\uFEFF# Título\n\n## Seção\n\nTexto.\n")).toEqual({
			title: "Título",
			chunks: [{ heading: "Seção", text: "Texto." }],
			tooLong: false,
		});
	});

	// Front matter is where Obsidian keeps a note's properties: data about the note, not text to search.
	// A # comment in it isn't a heading either, nor the note's title (spec §4.3).
	it("skips the front matter, from the note's first line of --- to the next line of ---", () => {
		const note = "---\ntags: [estudo]\n# comentário do yaml\n---\n\n# Título\n\nTexto.\n";

		expect(chunkNote("estudos/x.md", note)).toEqual({
			title: "Título",
			chunks: [{ heading: "Título", text: "Texto." }],
			tooLong: false,
		});
	});

	it("finds the front matter after a byte-order mark, in a note with Windows line endings", () => {
		const note = "\uFEFF---\r\ntags: [estudo]\r\n---\r\n## Seção\r\n\r\nTexto.\r\n";

		expect(chunkNote("estudos/x.md", note).chunks).toEqual([{ heading: "Seção", text: "Texto." }]);
	});

	// Only a block at the very top is front matter. Further down, --- is text: a line across the page,
	// or the underline of a Setext heading, which doesn't split either.
	it("keeps a block between --- lines that isn't at the top of the note", () => {
		const text = "Antes.\n\n---\ntags: [estudo]\n---\n\nDepois.";

		expect(chunkNote("estudos/x.md", `# Título\n\n${text}\n`).chunks).toEqual([{ heading: "Título", text }]);
	});

	it("keeps a first line of --- that no other line of --- closes", () => {
		expect(chunkNote("estudos/x.md", "---\n\n# Título\n\nTexto.\n")).toEqual({
			title: "Título",
			chunks: [
				{ heading: "Título", text: "---" },
				{ heading: "Título", text: "Texto." },
			],
			tooLong: false,
		});
	});

	// Front matter opens with exactly ---, on the note's very first line. Anything else is text, so the
	// # line under it is a heading, and here the note's title.
	it.each([
		["a blank first line", "\n---"],
		["four dashes", "----"],
		["a space after the dashes", "--- "],
	])("doesn't take a block that starts with %s for front matter", (_case, opening) => {
		const note = `${opening}\ntags: [estudo]\n# comentário\n---\n\nTexto.\n`;

		expect(chunkNote("estudos/x.md", note).title).toBe("comentário");
	});

	// The line that closes the front matter has to be exactly --- too, as Obsidian writes it. Any other
	// line leaves the block open, so it runs on to the next line of --- and takes the text up to it
	// along (spec §10).
	it.each([
		["a space after the dashes", "--- "],
		["three dots", "..."],
	])("doesn't close the front matter at a line with %s", (_case, closing) => {
		const note = `---\ntags: [estudo]\n${closing}\n\n# Engolido\n\nTexto.\n\n---\n\n## Seção\n\nMais.\n`;

		expect(chunkNote("estudos/x.md", note)).toEqual({
			title: "x",
			chunks: [{ heading: "Seção", text: "Mais." }],
			tooLong: false,
		});
	});

	it("splits a section over 1,000 characters at blank lines, into pieces of up to 1,000", () => {
		const a = "a".repeat(600);
		const b = "b".repeat(600);
		const c = "c".repeat(300);

		expect(chunkNote("estudos/x.md", `## Longa\n\n${a}\n\n${b}\n\n${c}\n`).chunks).toEqual([
			{ heading: "Longa", text: a },
			{ heading: "Longa", text: `${b}\n\n${c}` },
		]);
	});

	it("keeps a section of exactly 1,000 characters whole", () => {
		const text = `${"a".repeat(499)}\n\n${"b".repeat(499)}`;

		expect(chunkNote("estudos/x.md", `## Seção\n\n${text}\n`).chunks).toEqual([{ heading: "Seção", text }]);
	});

	it("gives a paragraph over 1,000 characters a chunk of its own", () => {
		const long = "x".repeat(1500);

		expect(chunkNote("estudos/x.md", `## Seção\n\nCurto.\n\n${long}\n\nFim.\n`).chunks).toEqual([
			{ heading: "Seção", text: "Curto." },
			{ heading: "Seção", text: long },
			{ heading: "Seção", text: "Fim." },
		]);
	});

	it("keeps the first 40 chunks of a longer note, and says it was too long", () => {
		const sections = Array.from({ length: 41 }, (_, i) => `## S${i + 1}\n\nTexto ${i + 1}.\n`);

		const { chunks, tooLong } = chunkNote("projetos/longa.md", sections.join("\n"));

		expect(chunks).toHaveLength(40);
		expect(chunks.at(-1)).toEqual({ heading: "S40", text: "Texto 40." });
		expect(tooLong).toBe(true);
	});

	it("keeps all 40 chunks of a note with exactly 40", () => {
		const sections = Array.from({ length: 40 }, (_, i) => `## S${i + 1}\n\nTexto ${i + 1}.\n`);

		const { chunks, tooLong } = chunkNote("projetos/longa.md", sections.join("\n"));

		expect(chunks).toHaveLength(40);
		expect(tooLong).toBe(false);
	});

	it("gives an empty note no chunks", () => {
		expect(chunkNote("ideias/vazia.md", "")).toEqual({ title: "vazia", chunks: [], tooLong: false });
	});
});

describe("embeddingText", () => {
	// So a passage carries its context: which note, and which section of it (spec §4.3).
	it("starts with the note's title and the chunk's heading, then a blank line and the text", () => {
		const text = embeddingText("Decisões: aprovaoab-mcp", { heading: "2026-11-25: v1 sem login", text: "As provas são públicas." });

		expect(text).toBe("Decisões: aprovaoab-mcp > 2026-11-25: v1 sem login\n\nAs provas são públicas.");
	});
});
