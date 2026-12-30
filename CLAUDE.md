# CLAUDE.md

Cérebro MCP is a remote MCP server that gives all my AI clients the same Markdown notes. I'm building it to learn: you write the code, and I review every PR.

- What and why: [docs/prd/v1.md](docs/prd/v1.md)
- How: [docs/spec/v1.md](docs/spec/v1.md), the source of truth for v1. Build in the order of its §12.

## How we work

1. **One PR per item of the build plan** (spec §12). Small and focused; nothing outside its scope.
2. **Tests first.** One commit with the failing tests, then the commit that makes them pass. `npm test` and `npm run typecheck` are green before you ask for review.
3. **A fresh review before mine.** Before asking me, have a separate agent with a clean context (a subagent or a new session) review the diff against the spec and this file. Fix what it finds, and say in the PR what changed because of it.
4. **The spec decides.** If something isn't in it, or you think it's wrong, stop and ask in the PR instead of deciding silently. Once we decide, update the spec in the same PR.
5. **Every design decision is an ADR** in `docs/adr/NNN-short-title.md` (template below), written in the PR that implements it. You draft it; I rewrite the reasoning in my own words.
6. **Keep v1 simple on purpose.** The known limitations in spec §10 are deliberate: I want to hit each one in real use before fixing it in v2. In v1, don't add retries, queues, version checks, OAuth or keyword search. If you spot a new limitation, add it to §10 instead of fixing it.
7. **Don't copy code from [YudiG12/second-brain-mcp](https://github.com/YudiG12/second-brain-mcp).** It's the inspiration, not the source. Build from the spec and the official docs (Cloudflare, the MCP SDK, GitHub's API). Its MIT license would require keeping its copyright notice on anything copied, and the point of this project is that the code is mine.
8. **Explain, don't impress.** I'm learning: prefer clear code to clever code, and add a short comment wherever the reason isn't obvious from the code itself.

## Every PR description

```markdown
## What
## Why
## How to test
## Risks and limitations
## Questions for the reviewer
3 to 5 questions I must be able to answer before merging: why it's designed this way,
what breaks if a piece fails, and how the tests prove it works. I answer them in a PR
comment; if I can't, explain before I merge.
## Read more
1 or 2 links to the official docs behind this PR.
```

Don't add a "Generated with Claude Code" line to the description.

## Secrets

- Never in the repo, a PR, a log or a command argument. Local values go in `.dev.vars`, which is gitignored.
- I set production secrets myself with `npx wrangler secret put <NAME>`. Never ask me to paste one in the chat.
- Never log request headers or URLs: the `Authorization` header carries the MCP token. Cloudflare still adds the request's URL to every log event (spec §7), so a route that logs can't have anything private in its URL (NFR7).
- `~/.config/cerebro/` holds my private golden set (spec §11.1). No agent reads anything in it, or runs `scripts/eval.ts`, not even as a smoke test: the eval reads the golden set before it connects. Only I run the eval.

## Conventions

- TypeScript in strict mode, ES modules; `zod` for tool inputs.
- English for code, docs, commit messages and tool descriptions. The notes themselves are in Portuguese.
- Deployment-specific values live in `wrangler.jsonc`; don't hard-code them anywhere else.
- Scripts are Node ES modules (`scripts/*.mjs`), not shell scripts, so they run the same in PowerShell on Windows and on Linux, where CI runs (ADR 008).
- A script can be TypeScript (`scripts/*.ts`), which Node 24 runs by stripping the types: only syntax Node can strip (no `enum`, `namespace` with code, parameter properties or `import x =` aliases), relative imports ending in `.ts`, and the `type` keyword on type imports. Node checks no types; `npm run typecheck` does (ADR 014). Logic goes in `scripts/lib/`, without `node:` imports, so the tests run it in workerd; the terminal code the scripts share, `scripts/lib/cli.ts`, is the exception.
- Commit messages in the imperative, under 72 characters (`Add record_decision`).

## Commands

| Command | What it does |
|---|---|
| `npm test` | Vitest, inside workerd |
| `npm run typecheck` | Generates the Worker's types (`wrangler types`), then `tsc --noEmit` on `src`, `test` and `scripts` |
| `npx wrangler dev` | Local server, reading `.dev.vars` |
| `node scripts/setup.mjs` | Checks that the `account_id` in `wrangler.jsonc` is one of your login's accounts, creates the Vectorize index if it's missing (or, when your login can't, prints how to create it with a temporary API token), lists the secrets the Worker still lacks, and prints the steps to do by hand (safe to re-run) |
| `node scripts/reindex.mjs <worker URL>` | Asks for `ADMIN_SECRET` at a prompt, then calls `/admin/reindex` page by page until it's done (safe to re-run) |
| `node scripts/eval.ts <worker URL>` | Only I run it (see Secrets). Runs my private golden set (`~/.config/cerebro/golden.jsonl`) through `search_notes` and prints recall@5 and MRR per kind, then the misses, which stay on the terminal (spec §11.1). The token comes from `CEREBRO_MCP_TOKEN` |
| `node scripts/measure.ts <worker URL> [--runs N]` | Times a write, a search, and search catching up after a write and after a delete: 4 to 10 minutes a run, 10 runs by default, so 40 minutes to about 1h40 (spec §11.2). It writes ideas to the notes and deletes them. The token comes from `CEREBRO_MCP_TOKEN` |
| `node scripts/tail.ts` | Shows each request the live Worker gets while it runs, with its CPU time and duration, from `wrangler tail`, and prints tables of them on Ctrl+C (spec §10). It keeps a fixed list of fields, only in memory (ADR 016), and uses your `wrangler login` |

Deploys run in CI when a PR is merged into `main`.

## ADR template

```markdown
# ADR NNN: <the decision in a few words>

| | |
|---|---|
| **Status** | Proposed / Accepted / Superseded by ADR NNN |
| **Date** | YYYY-MM-DD |

## Context
## Decision
## Alternatives considered
## Consequences
## Revisit when
```
