# ADR 011: The webhook indexes each touched note as it is on the branch now

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-15 |

## Context

The first version of the spec had the webhook replay each push: collapse its commits into a final state per note, then read each added or modified note at the push's `after` commit, and delete each removed one.

GitHub's docs don't promise that pushes are delivered in the order they happened, and a delivery can come again: "Redeliver" in the webhook's Recent Deliveries sends an old one, as it was, up to three days later. That button is also the fix for a failed indexing, since nothing retries on its own (spec §10). Replaying an old push puts that push's text back in the index, over a newer one, and indexes again a note that a later push deleted.

## Decision

For each note a push touched (added, removed or modified, in any of its commits), the webhook reads the note as it is on `main` now. If it's there, it's indexed; if not, its ids 0 to 39 are deleted. The push only says which notes to look at; its `before` and `after` commits aren't used. The webhook and the reindex index a note the same way, in the same code.

## Alternatives considered

- **Read at the push's `after` commit**, the spec's first plan: it indexes exactly what that push brought, but an old delivery, late or redelivered, writes old text over new.
- **Remember which commit each note was indexed at**, and skip anything older: correct even for two pushes at once, but it needs storage (KV or D1) and a check before every write, which v1 leaves out on purpose (CLAUDE.md: no version checks).

## Consequences

- Redeliver is safe, and it becomes the way to fix a failed indexing (spec §10).
- A late delivery can't bring back old text, nor a deleted note.
- One race is left: two pushes seconds apart, where the first webhook reads the note before the second push and writes after the second webhook. Search then keeps the earlier text until the note changes again or the reindex runs (spec §10).
- A removed note still costs a read on GitHub (a `404`), so every touched note costs the same: up to 4 calls, which spec §5.2 assumes count toward the 50 subrequests.
- The tests' fake GitHub serves the branch only, with no history by commit.

## Revisit when

The race shows up in real use. Then the fix is the version check above, in v2.
