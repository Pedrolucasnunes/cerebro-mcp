# Changelog

What changed in each version. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). A major version is one that can break a client or a deploy: the tools, the address `/mcp` with its token, or the configuration (the values in `wrangler.jsonc` and the names of the secrets).

## [1.0.0] - Unreleased

The first release. What it doesn't do is in the [README](README.md#what-it-doesnt-do).

### Added

- Eight tools over MCP: `list_notes`, `read_note`, `search_notes`, `save_idea`, `record_decision`, `write_note`, `edit_note` and `delete_note`. The notes are Markdown files in a private GitHub repo, and every write is a commit.
- Search by meaning, with bge-m3 on Workers AI and Vectorize. It gives the best passage of each note.
- Indexing on every push, through a signed GitHub webhook, whether the change came from Claude or from outside. A reindex covers the notes that were already there.
- One token for all clients, in the `Authorization` header. An MCP request without it gets the same `404` as a page that doesn't exist.
- Scripts to set it up (`setup.mjs`, `reindex.mjs`) and to measure it (`eval.ts`, `measure.ts`, `tail.ts`).

[1.0.0]: https://github.com/Pedrolucasnunes/cerebro-mcp/releases/tag/v1.0.0
