# ADR 003: Search by meaning with bge-m3 on Workers AI and Vectorize

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-15 |

## Context

Search has to find a note by what it means, not only by its words: "o que eu decidi sobre o plano grátis?" should find the decision about Workers Free (PRD, G3). The notes are in Portuguese. It has to cost nothing (G5), and the server is a Cloudflare Worker (ADR 001).

## Decision

Turn each chunk of a note (ADR 006) into 1024 numbers with `@cf/baai/bge-m3` on Workers AI, a multilingual embedding model, and keep them in the Vectorize index `cerebro`, which compares them by cosine. The Worker reaches both through bindings (`AI` and `VECTORS` in `wrangler.jsonc`), with no API keys.

A note's chunks go to Workers AI in one call, with `truncate_inputs: true`, so a passage too long for the model is cut instead of failing the whole note. Each vector carries its note's path, its chunk number, its heading and the first 1,000 characters of its text, so search can answer without reading GitHub (spec §4.2).

`scripts/setup.mjs` creates the index (1024 dimensions, cosine) when it's missing. An index's settings can't be changed later, so the script stops with a message if an index by that name has others.

## Alternatives considered

- **An English-only model on Workers AI** (`bge-base-en-v1.5` and the like): smaller, but the notes are in Portuguese.
- **Embeddings from another provider** (OpenAI, Cohere): good multilingual models, but each one is an API key to keep and a bill to watch.
- **Another vector database** (Pinecone, pgvector): one more service and key, when Vectorize is a binding away.
- **Keyword search** (D1 with full-text search): it finds names and acronyms that meaning misses, but not a question asked in other words. It's v2's other half: hybrid search (PRD, non-goals).

## Consequences

- No keys: the bindings are the access, and `wrangler.jsonc` declares them.
- The free allowances should cover one person's notes: Workers AI gives 10,000 neurons a day, and bge-m3 costs about 1,075 neurons per million tokens; Vectorize's Free plan stores 5 million dimensions, about 4,880 vectors of 1,024 (spec §10).
- Neither service has a local copy. The tests use fakes of both, and `wrangler dev` runs without Vectorize (the binding has no `"remote": true`), so nothing local writes to the real index. Workers AI's binding is marked `"remote": true`, since it always runs on Cloudflare.
- Names and acronyms ("CLF-C02") are often missed by meaning alone (spec §10). The eval measures how much (spec §11).
- A new model, or new dimensions, means a new index and a full reindex.

## Revisit when

The eval shows search by meaning missing too much (above all `exact` cases), the notes outgrow the free allowances, or a better multilingual model comes to Workers AI.
