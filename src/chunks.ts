/**
 * Chunking by heading (spec §4.3, ADR 006). Notes are organized by headings, and a decision log has
 * one heading per decision, so each section becomes a chunk: search can return exactly the decision,
 * or the part of a study note, that was asked about.
 */

/** The most chunks a note gets. A note's vector ids are numbered 0 to 39 (spec §4.2). */
export const MAX_CHUNKS = 40;

/** The longest a chunk gets, in characters, unless a single paragraph is longer. */
const MAX_CHUNK_LENGTH = 1000;

/** One passage of a note. */
export interface Chunk {
	/** Its section's heading, or the note's title for text before the first heading. */
	heading: string;
	/** Its text, without the heading line. */
	text: string;
}

/** A note cut into chunks. */
export interface ChunkedNote {
	/** The text of the note's first # heading that has any, or else its file name without .md. */
	title: string;
	/** At most MAX_CHUNKS, in the order they come in the note. */
	chunks: Chunk[];
	/** True when the note had more than MAX_CHUNKS: the ones after that aren't indexed. */
	tooLong: boolean;
}

/**
 * A heading of level 1 to 3, as CommonMark defines it: up to 3 spaces, 1 to 3 #s, then a space or the
 * end of the line. So "#projeto" (an Obsidian tag) and "#### Detalhe" (level 4) aren't headings here.
 * The rest of the line, after that space, is the heading's text, which headingText trims; the `s` flag
 * lets `.` take any character, a line separator (U+2028) too.
 *
 * Only one part of the pattern can take spaces, and that keeps it fast. When three parts could, a line
 * of "#" and 800 spaces made the regex try every way of sharing the spaces out among them: a quarter of
 * a second, where a request gets 10 ms of CPU.
 */
const HEADING = /^ {0,3}(#{1,3})(?:[ \t](.*))?$/s;

/**
 * The line that opens a code block: up to 3 spaces, then 3 or more ` or 3 or more ~. After a run of `,
 * no other ` may follow on the line (CommonMark), so "```x``` é código" is inline code, not a block.
 * `(?=[^`]*$)` checks that: from there to the end of the line, no `.
 */
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;

/** A section of a note: a heading (none for the text before the first one) and the lines under it. */
interface Section {
	heading: string | undefined;
	level: number;
	lines: string[];
}

/**
 * Cuts a note into chunks: one per section (`#` to `###`), with no empty ones; a section over 1,000
 * characters is cut further at blank lines (spec §4.3).
 */
export function chunkNote(path: string, content: string): ChunkedNote {
	const sections = splitIntoSections(content);
	const title = sections.find((section) => section.level === 1 && section.heading)?.heading ?? fileTitle(path);

	const chunks: Chunk[] = [];
	for (const section of sections) {
		const text = section.lines.join("\n").trim();
		// A heading right before another one, like a note's # title, has no text of its own to search.
		if (!text) {
			continue;
		}
		for (const piece of splitAtBlankLines(text)) {
			chunks.push({ heading: section.heading ?? title, text: piece });
		}
	}
	return { title, chunks: chunks.slice(0, MAX_CHUNKS), tooLong: chunks.length > MAX_CHUNKS };
}

/**
 * The text embedded for a chunk: "<note title> > <heading>", a blank line, then the chunk. So a
 * passage carries its context: which note, and which section of it (spec §4.3).
 */
export function embeddingText(title: string, chunk: Chunk): string {
	return `${title} > ${chunk.heading}\n\n${chunk.text}`;
}

/** The note's sections in order, starting with the text before its first heading. */
function splitIntoSections(content: string): Section[] {
	const sections: Section[] = [{ heading: undefined, level: 0, lines: [] }];
	// While inside a code block, the run of ` or ~ that opened it. Nothing in there is a heading.
	let fence: string | undefined;

	// Some Windows editors start a UTF-8 file with a byte-order mark (U+FEFF), an invisible marker of
	// the encoding. It isn't text, and left in, it would keep the first line from being a heading.
	// readFile keeps it, so an edit writes it back: only chunking drops it.
	const text = content.replace(/^\uFEFF/, "");

	// \r?\n: a note saved on Windows can end its lines in \r\n.
	const lines = text.split(/\r?\n/);

	for (const line of lines.slice(frontMatterLength(lines))) {
		if (fence !== undefined) {
			if (closesFence(line, fence)) {
				fence = undefined;
			}
		} else {
			fence = FENCE.exec(line)?.[1];
			const heading = fence === undefined ? HEADING.exec(line) : null;
			if (heading) {
				sections.push({ heading: headingText(heading[2] ?? ""), level: heading[1]?.length ?? 0, lines: [] });
				// The heading line isn't part of the text: the chunk carries it as its heading.
				continue;
			}
		}
		sections.at(-1)?.lines.push(line);
	}
	return sections;
}

/**
 * How many lines of front matter the note starts with, counting both lines of `---`: the block from
 * its first line, if that's exactly `---`, to the next line that's exactly `---`. It's where Obsidian
 * keeps a note's properties, data about the note rather than text to search, and a `#` comment in it
 * isn't a heading (spec §4.3). Obsidian writes both lines as exactly `---`, so `---` with a trailing
 * space doesn't count. 0 when the first line isn't `---`, or when no other `---` closes the block.
 */
function frontMatterLength(lines: string[]): number {
	if (lines[0] !== "---") {
		return 0;
	}
	const closing = lines.indexOf("---", 1);
	return closing === -1 ? 0 : closing + 1;
}

/** Whether `line` closes the code block `fence` opened: the same character, at least as many times. */
function closesFence(line: string, fence: string): boolean {
	const run = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
	return run !== undefined && run[0] === fence[0] && run.length >= fence.length;
}

/**
 * A heading's text without the optional closing #s: "Seção ##" is "Seção" and "## ##" is empty, but
 * "C#" stays "C#": closing #s come after a space or tab (CommonMark). A loop rather than a regex,
 * because a regex that looks for them at the end of the text starts over at every space of a long run.
 */
function headingText(raw: string): string {
	const text = raw.trim();
	// Where the #s at the end of the text start; text.length when it doesn't end in #.
	let hashes = text.length;
	while (hashes > 0 && text[hashes - 1] === "#") {
		hashes -= 1;
	}
	// They close the heading when they are all of it, or come right after a space or tab.
	const closing = hashes === 0 || text[hashes - 1] === " " || text[hashes - 1] === "\t";
	return closing ? text.slice(0, hashes).trim() : text;
}

/** The file name without .md: "estudos/aws/cloud-practitioner.md" is "cloud-practitioner". */
function fileTitle(path: string): string {
	return (path.split("/").at(-1) ?? path).replace(/\.md$/, "");
}

/**
 * A section's text in pieces of up to 1,000 characters, cut only at blank lines, so a paragraph is
 * never split: one longer than 1,000 characters becomes a piece of its own.
 */
function splitAtBlankLines(text: string): string[] {
	if (text.length <= MAX_CHUNK_LENGTH) {
		return [text];
	}
	const pieces: string[] = [];
	let piece = "";
	// One or more blank lines (lines with nothing but spaces) separate two paragraphs.
	for (const paragraph of text.split(/\n(?:[ \t]*\n)+/)) {
		if (piece === "") {
			piece = paragraph;
		} else if (piece.length + 2 + paragraph.length <= MAX_CHUNK_LENGTH) {
			// + 2 for the blank line ("\n\n") that keeps the two paragraphs apart.
			piece += `\n\n${paragraph}`;
		} else {
			pieces.push(piece);
			piece = paragraph;
		}
	}
	pieces.push(piece);
	return pieces;
}
