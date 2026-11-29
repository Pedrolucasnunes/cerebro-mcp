# ADR 009: What a note is

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-11-26 |

## Context

The notes repo is also an Obsidian vault and a GitHub repo, so it can hold Markdown files that aren't notes: Obsidian's settings (`.obsidian/`) and its trash (`.trash/`), GitHub's own files (`.github/`), and hidden files. `list_notes` lists the notes now, and from PR 3 search indexes them. If the two disagreed on what a note is, search could return a file the list never shows, or the other way round.

## Decision

A note is a `.md` file with no path segment starting with `.`. One function, `isNote` in `src/notes.ts`, decides it. `list_notes` uses it, and PR 3's indexing will use it too.

The tools that read and write follow the same rule (PR 2, spec §3). `read_note` reads only notes, but any note `list_notes` can show, whatever its length or characters. The tools that write also refuse paths over 200 characters, backslashes, control characters, and the names Windows can't create: `< > : " | ? *`, a name ending in a space or a dot, and CON, PRN, AUX, NUL, COM1 to COM9 and LPT1 to LPT9, in any case and with any extension. The notes are also checked out on Windows, where Git can't create those names. The error for them lists what this rule refuses. To create a note, the model can choose another name on its own; a note that already has such a name, made outside MCP, can be read, but not changed through MCP.

## Alternatives considered

- **Every `.md` file**, the spec's first wording: the simplest rule, but Obsidian's trash and templates would show up in the list and in search.
- **A fixed list of folders to hide** (`.obsidian/`, `.trash/`, `.github/`): it misses a renamed Obsidian config folder and the hidden folders of any other tool.
- **A list of the folders that hold notes** (`ideias/`, `decisoes/`, …): every new folder would need a code change, while §4.1 allows any folder.
- **Obsidian's "Excluded files" setting, or an ignore file in the repo**: one more file to read on every call, and a second place to configure.
- **The same path rules for reads and writes**, the spec's first wording: one rule to explain, but `read_note` would refuse some notes `list_notes` shows, such as one whose path is over 200 characters, so the model couldn't read a note it was just shown.
- **Allowing the names Windows can't create**, with a row in spec §10: GitHub accepts them, but one note named "Por que Workers?" would stop `git pull` in the vault on Windows until it's renamed on GitHub.

## Consequences

- Moving a note to Obsidian's trash takes it out of the list, and from PR 3 out of search.
- A note can't live in a folder whose name starts with a dot: it would exist in the repo but never be listed or found.
- No tool reaches a file that isn't a note: `.obsidian/`, `.trash/` and `.github/` are out of reach through MCP, so `write_note` can't create a note the list would never show.
- A note whose path is over 200 characters, or has a backslash, a control character or a name Windows can't create, can be read through MCP, but not changed (spec §10).
- When the model picks a name Windows refuses, the error says what to avoid, and the model can choose another name without asking me.
- Two names that differ only in case, such as `Ideias/` and `ideias/`, are still allowed, and they clash on Windows. So do names too long for Windows (spec §10).

## Revisit when

A real note gets hidden, a file that isn't a note shows up in the list or in search, or the notes stop being checked out on Windows.
