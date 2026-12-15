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

	it("drops a heading's closing #s", () => {
		expect(chunkNote("projetos/x.md", "## Seção ##\n\nTexto.\n").chunks).toEqual([{ heading: "Seção", text: "Texto." }]);
	});

	// Notes are also edited on Windows, where a line can end in \r\n.
	it("reads Windows line endings", () => {
		expect(chunkNote("projetos/x.md", "## Seção\r\n\r\nTexto.\r\n").chunks).toEqual([{ heading: "Seção", text: "Texto." }]);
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
