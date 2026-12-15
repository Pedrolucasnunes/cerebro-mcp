# ADR 007: Decisions as a dated log per project

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-11-28 |

## Context

Decisions get lost in old chats (PRD, problem 2). `record_decision` keeps them, and weeks later search (PR 4) has to find "o que eu decidi sobre login?" with its reason. Two agents can record a decision for the same project at the same time.

## Decision

One Markdown note per project, `decisoes/<project slug>.md`, starting with `# Decisões: <project>`. Each decision goes at the end: `## YYYY-MM-DD: <decision>`, dated in `TIMEZONE`, a blank line, and the reason (spec §4.1).

`record_decision` only appends. It reads the log and its sha together, adds the entry, and commits against that sha. When the log changed in between (`409`), or another agent created it (`422`), it reads again and appends to the newer version, up to 3 times (spec §5.5). An append can be re-applied, so both entries land.

## Alternatives considered

- **One note per decision** (`decisoes/aprovaoab/2026-11-25-v1-sem-login.md`): no two agents ever write the same file, but a project's decisions are scattered, and reading them in order means listing and reading many notes.
- **Front matter or a table per entry**: easier for a program to parse, but harder to read and edit in Obsidian, and search splits notes at headings anyway (ADR 006).
- **Newest first**: today's decision on top, but every append rewrites the start of the note, and the order breaks as soon as I add one by hand at the end.
- **`write_note` for decisions**: no new tool, but the model would rewrite the whole log every time, and `write_note` overwrites blindly (spec §6).

## Consequences

- A project's decisions read in order, oldest first, in one note, and search can return the one entry that matches, by its heading (ADR 006).
- The project name decides the note: "AprovaOAB MCP" and "aprovaoab mcp" share a log, "AprovaOAB" gets another. The tool's description tells the model to check the existing logs with `list_notes`.
- A project whose slug is a name Windows reserves, such as "Aux" (`decisoes/aux.md`), gets an error that asks for a word added to the project's name, the same one every time, so its decisions stay in one log (spec §3).
- The title keeps the project name the first entry used.
- An entry's heading is one line: line breaks in the decision become spaces.
- It's the only tool in v1 that retries (spec §5.5; CLAUDE.md rule 6).

## Revisit when

A project's log gets too long to read, or decisions land in the wrong log because of how the project was named.
