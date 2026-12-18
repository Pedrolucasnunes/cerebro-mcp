# ADR 012: Search asks for the 50 closest chunks and keeps each note's best

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-18 |

## Context

`search_notes` returns notes, each with its best passage (spec §3), but Vectorize returns chunks: a note can have up to 40 of them (ADR 006). Grouping the chunks by note is ours to do, and each chunk needs its metadata for that: its note's path, its heading and its text (spec §4.2).

The spec's first version asked for the 20 closest chunks. That's the limit of the legacy indexes: "For legacy Vectorize (V1) indexes, `topK` is limited to 20, and the `returnMetadata` is a boolean field." The index `cerebro` is a V2 index, made with `wrangler vectorize create`. For V2, Vectorize's docs say "an upper limit of `100` for the `topK` value. However, for a query operation with `returnValues` set to `true` or `returnMetadata` set to `all`, `topK` is limited to a maximum value of `50`." `returnMetadata: "indexed"` returns only the fields that have a metadata index, and this index has none.

Without the values, the scores "will be an approximation of the real distance/similarity". Asking for them, the same page says, allows "the computation of exact match scores and increasing the accuracy of the results": the approximation can change which chunks come back, not only their scores. The page doesn't say by how much.

## Decision

1. Embed the query as it came, with bge-m3 and the same call that embeds the chunks. bge-m3 "no longer requires adding instructions to the queries" (its model card).
2. Ask Vectorize for `{ topK: 50, returnMetadata: "all" }`, and leave `returnValues` false.
3. Group the matches by `metadata.path`, keep each note's highest-scoring chunk, sort the notes by that score (equal scores by path), and return the top `limit`.
4. Leave out a match whose metadata lacks a path, heading or text. The indexer writes all three on every vector (spec §4.2), so only a vector put in the index by hand would lack one.

## Alternatives considered

- **20 chunks, as the spec said:** V1's limit. The same call, at the same cost, covers fewer notes.
- **100 chunks without metadata, then `getByIds` for the winners:** more notes covered, but one more call and more code.
- **A metadata index on `path`, then a second query with `$nin` and the notes already found:** it fills `limit` when the first 50 chunks come from fewer notes, but at the price of a second query and an index to set up.
- **Grouping by the id's prefix,** the hash of the path: the metadata is needed anyway, for the path, heading and text.
- **`returnValues: true`, for exact scores and more accurate results:** the answer would carry 51,200 numbers (50 chunks of 1,024). PR 3b recorded that, in Node, the numbers of 40 chunks took 8 to 11 ms to pass through JSON twice, in from Workers AI and out to Vectorize. Reading 50 chunks' numbers once would still take a good part of the 10 ms of CPU a request gets, and the numbers themselves aren't part of the answer.

## Consequences

- When the 50 chunks come from fewer notes than `limit`, fewer notes come back (spec §10). A note has at most 40 chunks, so when the index has 2 notes or more and `limit` is 2 or more, at least 2 notes come back.
- If the 50 chunks are the 50 closest, the notes that come back are the closest ones, in order: if any chunk of a note is among the 50, so is its best one, and a note with none among them is no closer than the 50th chunk.
- But the scores are approximate, the docs don't say by how much, and the approximation can also change which chunks make the 50. When two are nearly tied, they can trade places: two notes can come back in the wrong order, the passage chosen for a note may not be exactly its best, and a note nearly tied with the 50th chunk may or may not come back.
- Two subrequests: the embedding and the query.
- The cost doesn't depend on `topK`. Vectorize counts queried dimensions as "(queried vectors + stored vectors) * dimensions", so 50 costs what 20 would (spec §10).
- The docs warn that with `"all"`, "Queries may run slower". Spec §11.2 measures the search's latency in PR 5.
- The tests' fake index scores exact cosines, so the tests keep the scores they compare well apart.

## Revisit when

The eval (spec §11) shows misses that more notes or exact scores would fix, `search_notes` often returns fewer notes than asked for, or §11.2 shows search is slow.
