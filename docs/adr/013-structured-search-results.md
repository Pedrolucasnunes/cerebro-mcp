# ADR 013: `search_notes` returns structured results, with the same JSON as text

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-18 |

## Context

PR 5's scripts read search results (spec §11):
- `eval.ts` needs the paths in order, for recall@5 and MRR;
- `measure.ts` needs to know whether a note is among them, to time a write reaching search and a delete leaving it.

Reading paths out of wording is brittle. Any change to the text breaks the eval, and a note's passage could look like a result line.

An MCP tool can declare an `outputSchema` and return `structuredContent`. The MCP spec says: "Servers **MUST** provide structured results that conform to this schema. Clients **SHOULD** validate structured results against this schema." It also says: "For backwards compatibility, a tool that returns structured content SHOULD also return the serialized JSON in a TextContent block." The wording is the same in the revisions of 2025-06-18, 2025-11-25 and 2026-07-28. None of them says which of the two a client passes to the model.

## Decision

`search_notes` declares an `outputSchema` (zod): `{ results: [{ path, heading, score, text }] }`, with a description on each field, including what a score means. It returns:
- that object in `structuredContent`;
- `JSON.stringify` of the same object as its one text block.

An empty index gives `{ "results": [] }`, not an error. A failure is a tool error, in text only: the SDK checks the schema only on results that aren't errors. The other tools keep answering with one text block.

## Alternatives considered

- **Text only, with `eval.ts` parsing lines:** less code now, but the eval breaks when the wording changes.
- **Readable text next to `structuredContent`:** it could have had a header (how many notes, what a score means) and a message of its own for an empty index. It goes against the SHOULD, and it's more code to write and test.
- **Two text blocks, one readable and one JSON:** the model would read every passage twice.

## Consequences

- The server checks every result: in `@modelcontextprotocol/server` 2.4.0, it answers with a tool error instead of a result that doesn't match the schema.
- A client may check it again, but MCP says only that clients SHOULD. `@modelcontextprotocol/client` 2.4.0 checks it once it has listed the tools, and not before. A test searches after listing them, so the suite runs that check, and PR 5's `eval.ts` lists the tools before its first search (spec §11.1).
- An object goes through unchanged in both protocol eras.
- The model sees the same data, whichever of the two the client passes on.
- What a score means is only in the `outputSchema`'s descriptions, and an empty index has no message of its own.
- Changing the result's shape means changing the schema, and the tests pin it.

## Revisit when

The manual test shows the Claude app giving the model something worse than plain text would, or another tool needs a structured result.
