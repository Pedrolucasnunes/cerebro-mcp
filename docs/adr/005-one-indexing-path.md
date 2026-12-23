# ADR 005: One indexing path: the push webhook

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-15 |

## Context

Notes change in two ways: through the MCP tools, which commit to GitHub, and outside MCP, in Obsidian or on GitHub, with a `git push` (ADR 002). Search has to catch up with both, within about two minutes (NFR4).

## Decision

Only the push webhook indexes. GitHub sends a push event for every push to `main`, the commits the tools make through its API included, so one path covers both ways of changing a note. The tools never index: they answer as soon as GitHub confirms the commit, with "Search catches up within a couple of minutes." at the end of the result (spec §3).

## Alternatives considered

- **Index in each tool, and again on the push:** search would catch up a few seconds sooner after a tool's write, but every change through MCP would be indexed twice, by two pieces of code that have to agree, and a tool call would also call Workers AI and Vectorize, whose calls we assume count toward its 50 subrequests (spec §5.2).
- **Poll the repo on a schedule** (a Cron Trigger): no webhook to set up, but changes wait for the next run, and every run reads GitHub whether anything changed or not.
- **Index only on demand** (the reindex): simple, but search would be stale until someone remembers to run it.

## Consequences

- One path to build, test and explain: a push, then the webhook (spec §5.2).
- A tool's write reaches search after the webhook (seconds) and after Vectorize applies the change, which took minutes in the one session measured so far (spec §3). The result says so, so the model doesn't search right away and conclude the note is missing.
- If the webhook is off, misconfigured or failing, nothing gets indexed, and GitHub's delivery log still shows success when the indexing failed (spec §10). The reindex rebuilds it all (spec §5.3).
- It rests on a premise GitHub's docs don't state in so many words: that a commit made through the contents API sends the push event. The PR 3 test plan checks it with a `save_idea`.
- 2026-12-23: spec §11.2 measured search catching up, up to about 3 minutes after a write or a delete, and PR 5 changed NFR4 and the write results to "a few minutes" (spec §3). The quotes above are as they were when this ADR was written.

## Revisit when

The premise turns out wrong, the webhook proves unreliable in real use, or the delay after a tool's write gets in the way.
