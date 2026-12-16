# ADR 006: Chunking by heading, with the note's title and heading in front

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-15 |

## Context

Search returns passages, not whole notes, so a note has to be cut into chunks before it's embedded (ADR 003). My notes are organized by headings, and a decision log has one heading per decision (spec §4.1). A question like "o que eu decidi sobre o login?" should come back with that decision, not with the whole log. A passage cut out of its note also loses what it's about: "Usar Workers." means little without "AprovaOAB" and the decision's heading.

## Decision

Cut each note at its headings of level 1 to 3 (spec §4.3), as CommonMark writes them: a `#` needs a space after it, so an Obsidian tag (`#projeto`) doesn't cut, and nothing inside a code block does. Each section with text is one chunk; a heading with nothing under it makes none. A section over 1,000 characters is cut again at blank lines, never inside a paragraph. A note gets at most 40 chunks; past that, the rest isn't indexed and the log says `note_too_long`.

The text embedded for each chunk starts with `<note title> > <heading>`: the title is the note's first `#` heading with text, or its file name without `.md`. Text before the first heading takes the title as its heading.

Front matter isn't indexed: the block from the note's first line, if that's exactly `---`, to the next line that's exactly `---`, as Obsidian writes them. It's where Obsidian keeps a note's properties, which are data about the note, not text to search, and a `#` comment in it would otherwise be taken for a heading, even the title. Only that block counts: further down, `---` is text, a line across the page or the underline of a Setext heading.

The ids are the first 12 bytes of SHA-256 of the path, then the chunk's number, 0 to 39 (spec §4.2). They are known from the path alone, so indexing a note again replaces its vectors, and deletes the ones a longer version left, without asking Vectorize what it has.

The chunker reads the note line by line, with no Markdown library.

## Alternatives considered

- **Fixed-size windows with overlap**, the usual default: they cut decisions in half and lose the headings.
- **One vector per note:** a long note's topics blur into one vector, and search can't say which decision matched.
- **Cutting at every heading level** (`####` too): sections so small they say little on their own.
- **No prefix:** a short passage loses its note and its section.
- **Front matter indexed as text:** search could return a note's properties as its best passage.
- **Also taking `---` with a space after it as either line, or `...` as the closing one:** Obsidian writes exactly `---`. Front matter written another way is a known limitation (spec §10), to hit in real use before matching more.
- **A Markdown parser:** it would also handle Setext headings (`===` underlines) and HTML blocks, but it's a dependency, and CPU time inside the Worker is scarce (10 ms on the Free plan).

## Consequences

- A decision log's entry is one chunk, so search can return exactly the decision asked about.
- A note with more than 40 sections loses the rest from search, and the log says so.
- A Setext heading doesn't cut the note. Obsidian writes headings with `#`, so it shouldn't matter.
- A note's properties, its tags included, don't help search find it.
- A note that opens with a line across the page (`---`) but has no front matter loses its text up to the next `---` from search (spec §10).
- Front matter not marked by exactly `---` isn't handled: opened another way, it's indexed as text, `#` comments and all; closed another way, it runs on to the next `---` (spec §10).
- Lengths count UTF-16 units, as JavaScript does: close enough to characters for Portuguese text.
- Every note costs up to 40 ids, whether it uses them or not: deleting leftovers is one call for ids `n` to `39`.

## Revisit when

The eval (spec §11) shows chunks too long or too short, or the prefix hurting the scores, or notes that need more than 40 chunks.
