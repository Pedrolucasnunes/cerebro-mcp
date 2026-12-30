# Cérebro MCP

A remote [MCP](https://modelcontextprotocol.io) server that gives my AI clients one memory: the Markdown notes in a private GitHub repo, which they read, write and search by meaning. (*Cérebro* is Portuguese for *brain*.)

It works with Claude in the browser and on the phone, and with Claude Code. I built it to learn: Claude Code writes the code, and I decide and review ([how](#how-it-was-built)). You can [deploy your own](#deploy-your-own).

## Demo

*To come before this PR leaves draft: a real conversation, first in Claude Code, then on the phone.*

## How it works

```mermaid
flowchart LR
    claude["Claude<br/>Claude Code"]
    worker["cerebro-mcp<br/>Cloudflare Worker"]
    notes[("Markdown notes<br/>private GitHub repo")]
    me["Me, in Obsidian"]
    ai["Workers AI<br/>embeddings"]
    index[("Vectorize<br/>search index")]

    claude -- "MCP, with a token" --> worker
    worker -- "read, commit" --> notes
    notes -- "webhook on every push" --> worker
    notes <-- "git pull, push" --> me
    worker --> ai
    worker -- "update, search" --> index
```

Every note is a file in GitHub, so I can see and undo any change. When a note changes, by Claude or by me, GitHub tells the Worker, which updates the search index.

## What I measured

| | Result | Sample | Date |
|---|---|---|---|
| A right note in the top 5 | 35 of 35, but not always first: MRR 0.83 (1.00 is always first) | 35 questions, only 23 notes | 2026-12-23 |
| Search | 1.7 s median, 2.8 s max | 8 searches | 2026-12-23 |
| A new note shows up in search | 67 s median, 181 s max | 7 notes | 2026-12-23 |
| CPU per request (free plan: 10 ms, with some tolerance) | 12 ms median, 55 ms max, none failed | 66 requests | 2026-12-28 |
| Requests open for over a minute | 9 before [the fix](docs/adr/017-no-tool-list-changes.md), 0 after | 66 and 49 requests | 2026-12-28 and 29 |

How I measured each one, failed runs included: [the spec, §10.1 and §11](docs/spec/v1.md#11-measurements-and-evals).

## Decisions worth reading

Every design decision has a short record, an ADR, in [docs/adr](docs/adr). I'd start with these five:

| ADR | Why it's worth reading |
|---|---|
| [002: GitHub as the source of truth](docs/adr/002-github-source-of-truth.md) | The notes aren't in a database. Every change is a commit, and the search index can be rebuilt from them |
| [005: One indexing path](docs/adr/005-one-indexing-path.md) | What Claude writes and what I push are indexed the same way, by one webhook. The price: when the webhook is down, nothing gets indexed |
| [010: The token in a header](docs/adr/010-token-in-a-header.md) | It replaces [ADR 004](docs/adr/004-secret-in-the-url.md), which put the token in the URL: what changed, and what it cost |
| [011: Index the branch as it is now](docs/adr/011-index-the-branch-as-it-is.md) | Webhooks can arrive late, out of order or twice. Each one only says which notes to read again, so an old one can't bring old text back. One race is left, and the ADR says which |
| [017: No tool-list changes](docs/adr/017-no-tool-list-changes.md) | Some requests stayed open for minutes. I measured them, found out why, changed one setting and checked it on the live server |

An ADR marked *Proposed* still has Claude's draft of the reasoning, and today that's all of them. Next, I rewrite them in my own words, and each one becomes *Accepted*.

## What it doesn't do

v1 is small on purpose: I want to hit each limit in real use before I fix it. These matter most, and [the spec has all of them](docs/spec/v1.md#10-known-limitations-on-purpose):

- **One token, no OAuth.** Whoever has the token can read, change and delete every note. ChatGPT can't connect, because it has no way to send the token.
- **One person.** No accounts, and no screen of its own: you use it through Claude, and can edit the same notes in Obsidian or on GitHub.
- **Search by meaning only.** With no keyword search, a name or a code can be missed, or come back below other notes.
- **Search lags.** A change takes a few minutes to get there, most of them inside Vectorize. The slowest I've seen took up to 4 minutes for a new note, and about 6 for a deleted one (one of each, in December 2026).
- **No retries.** If a note fails to index, the most you get is a line in the Worker's log. Running the reindex tries again.
- **The last write wins.** `write_note` replaces the whole note, even if it changed after Claude read it. The version before is still in Git.
- **The free plan is tight.** 37 of the 66 requests I measured went over its 10 ms of CPU. None failed, but Cloudflare says it stops a Worker that goes over the limit consistently. And a push indexes at most 10 notes: the rest wait for the reindex.
- **Some Portuguese.** The folders `ideias/` (ideas) and `decisoes/` (decisions), the title of a decision log, and the phrases that tell Claude when to use a tool ("salva essa ideia") are fixed in the code.

## How it was built

Each step of the [build plan](docs/spec/v1.md#12-build-plan) is a pull request. (The plan's numbers aren't GitHub's: its PR 3 is #4.) The usual path:

1. Claude Code writes a plan. I question it, change it and approve it.
2. It writes failing tests first, then the code that makes them pass.
3. Another agent, with a clean context, reviews the changes against the spec, and Claude Code fixes what it finds.
4. I review the PR and answer its questions in a comment: why it's designed this way, what breaks if a piece fails, how the tests prove it works. Then I merge, and GitHub Actions deploys it.

I also use a second Claude, in the chat app, to check the plans and the PRs, and to correct and organize my answers.

Two PRs where my review changed the result:

- **[#4](https://github.com/Pedrolucasnunes/cerebro-mcp/pull/4):** the text said, as a fact, that calls to Workers AI and Vectorize count toward Cloudflare's limit of 50 per request. The docs don't say that, so I asked for it to be written as what it is: an assumption.
- **[#9](https://github.com/Pedrolucasnunes/cerebro-mcp/pull/9):** the plan was to try a risky change on a test Worker first. But the daily request limit belongs to the whole account, so a runaway loop there would take Cérebro down just the same. I dropped the test Worker, and checked on the live server with the rollback ready.

## Deploy your own

Read [what it doesn't do](#what-it-doesnt-do) first. You need Node 24 or newer, Git, a GitHub account, a [Cloudflare account](https://dash.cloudflare.com/sign-up) (I use the free plan) and Claude (its free plan allows one custom connector).

1. **Make a private GitHub repo for your notes,** with at least one Markdown note in it.
2. **Get the code:**
   ```sh
   git clone https://github.com/Pedrolucasnunes/cerebro-mcp.git
   cd cerebro-mcp
   npm ci
   ```
3. **Log in to Cloudflare,** and copy your Account ID from the table that `whoami` prints:
   ```sh
   npx wrangler login
   npx wrangler whoami
   ```
4. **Make it yours.** In `wrangler.jsonc`, change `account_id`, `NOTES_REPO` (`<your-user>/<your-notes-repo>`) and `TIMEZONE` (such as `Europe/Lisbon`), and also `NOTES_BRANCH` if your notes aren't on `main`.
5. **Create the search index:**
   ```sh
   node scripts/setup.mjs
   ```
   Expect it to fail, as it did for me: my login could list the indexes in Vectorize, Cloudflare's vector database, but not create one. The script then prints how to create the index with a temporary API token. Do that, and run it again. It should now find the index, and stop because the Worker isn't deployed yet.
6. **Deploy:**
   ```sh
   npx wrangler deploy
   ```
   On a new Cloudflare account, it asks you to choose your `workers.dev` subdomain, which can take a few minutes to start working. At the end, it prints the Worker's address.
7. **Set the secrets.** Run `node scripts/setup.mjs` again. It lists the four secrets the Worker needs, and how to make each one. Set them, and run it again until none is missing.
8. **Connect it.** The script now prints the last steps: the connector in Claude, the webhook in your notes repo, and the reindex, which indexes the notes you already have. The connector belongs to your Claude account, so the phone app has it too, and so does Claude Code, if you log in to it with that account and not with an API key.
9. **Check it.** In a new conversation, ask Claude to save an idea. The commit shows up in your notes repo within seconds, and search finds the idea a few minutes later.
   - If Claude doesn't have the tools, check that the connector is on in that conversation (+ > Connectors). If it is, the address or the token is wrong: remove the connector and add it again.
   - If a tool fails, its message says what to check.

**What looks wrong, but isn't:**

- The Worker's address shows `Not Found` in the browser. So does `/mcp`, to anyone without the token.
- When you add the connector, Claude says that no server answered. It's the same `404`: continue anyway.
- Search doesn't find a note you've just saved. Give it a few minutes.

**To take it down:**

1. If you deploy from GitHub Actions, delete its Cloudflare token first. Otherwise, the next push deploys it all again.
2. Remove the connector in Claude and the webhook in your notes repo, and delete the GitHub token.
3. Run `npx wrangler delete`, then `npx wrangler vectorize delete cerebro`. If your login can't delete the index either, make another temporary token, with only *Account > Vectorize > Edit*. Put it in `CLOUDFLARE_API_TOKEN` at a prompt (in cmd, `set /p CLOUDFLARE_API_TOKEN=Token: `), run the second command again, close the window, and delete the token.

Your notes stay in their repo.

**To deploy from GitHub Actions** (optional):

1. Create an empty repo for your copy of the code, and set two Actions secrets in it, under Settings > Secrets and variables > Actions:
   - `CLOUDFLARE_API_TOKEN`: not step 5's temporary token, but one that stays, made from Cloudflare's *Edit Cloudflare Workers* template, for your account only.
   - `WORKERS_SUBDOMAIN`: your subdomain, without `.workers.dev`. Nothing reads it. It makes GitHub hide the Worker's address in the logs, which any GitHub user can read when the repo is public.
2. Commit your `wrangler.jsonc`, point your copy at that repo, and push:
   ```sh
   git commit -am "Use my account and my notes"
   git remote set-url origin https://github.com/<your-user>/<your-repo>.git
   git push origin main
   ```

Every push to `main` then runs the tests and deploys.

**To run the tests,** you need no account: `npm test` never reaches the network.

## Credit and license

Inspired by [YudiG12/second-brain-mcp](https://github.com/YudiG12/second-brain-mcp). No code comes from there: this project has [its own spec](docs/spec/v1.md), and was built from that and from the official docs.

[MIT](LICENSE): use it, change it and share it, as long as you keep the copyright notice. My notes are in another repo, which is private. What changes in each version is in the [changelog](CHANGELOG.md).
