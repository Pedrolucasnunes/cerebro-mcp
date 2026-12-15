# ADR 009: What a note is

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-11-26 |

## Context

The notes repo is also an Obsidian vault and a GitHub repo, so it can hold Markdown files that aren't notes: Obsidian's settings (`.obsidian/`) and its trash (`.trash/`), GitHub's own files (`.github/`), and hidden files. `list_notes` lists the notes now, and from PR 3 search indexes them. If the two disagreed on what a note is, search could return a file the list never shows, or the other way round.

## Decision

A note is a `.md` file with no path segment starting with `.`. One function, `isNote` in `src/notes.ts`, decides it. `list_notes` uses it, and PR 3's indexing will use it too.

The tools that read and write follow the same rule (PR 2, spec §3). `read_note` and `delete_note` take only notes, but any note `list_notes` can show, whatever its length or characters. The tools that create or change a note also refuse paths over 200 characters, backslashes, control characters, and the names Windows can't create: `< > : " | ? *`, a name ending in a space or a dot, and CON, PRN, AUX, NUL, COM1 to COM9, LPT0 to LPT9, CONIN$ and CONOUT$, in any case and with any extension, plus a folder named COM¹ to COM³, LPT¹ to LPT³ or `git~1`, at any level. The notes are also checked out on Windows, where Git can't create those names, except superscript folders below the top, which the rule refuses on purpose (see below). The error for them lists what this rule refuses. To create a note, the model can choose another name on its own; a note that already has such a name, made outside MCP, can be read or deleted, but not changed, through MCP. A delete creates no name, and deleting is how to get rid of such a note, so `delete_note` follows only the read rules. What guards a delete is my approval in the app, not the path rules; the tool's destructive hint asks the app to confirm first.

The list of reserved names comes from what Git for Windows does, tested name by name, not from a list in any documentation. The tests ran on my PC (Git for Windows 2.50.1, Windows 11 build 10.0.26300), on 2026-11-28 and 2026-12-12. Each name got a throwaway repo, holding a commit built with Git's plumbing so it could carry any name, then `git reset --hard` wrote it to disk.

- Git refuses ("invalid path") CON, PRN, AUX, NUL, COM1 to COM9, LPT0 to LPT9, CONIN$ and CONOUT$: in any case, with any extension, with spaces before the extension, and as a folder at any depth.
- Git also refuses a folder named `git~1`, in any case and at any depth: it's the short name Windows gives to `.git`. A file named `git~1.md` works.
- Windows refuses ("cannot create directory") a folder named COM¹, COM², COM³, LPT¹, LPT² or LPT³, but only at the top of the repo: Git creates that folder by its bare name, which Windows reads as a device. Below the top, and in a file name (`com¹.md`), they work. Here the rule is stricter than Git on purpose: it refuses those folders at any level, which is simpler to explain, costs nothing in practice, and doesn't depend on that odd behavior.
- COM0 works, as a file and as a folder, and so do `console.md`, `com10.md`, `lpt0x.md`, `conin.md`, `conin$x.md`, and folders such as `com⁴/` and `xcom¹/`.

## Alternatives considered

- **Every `.md` file**, the spec's first wording: the simplest rule, but Obsidian's trash and templates would show up in the list and in search.
- **A fixed list of folders to hide** (`.obsidian/`, `.trash/`, `.github/`): it misses a renamed Obsidian config folder and the hidden folders of any other tool.
- **A list of the folders that hold notes** (`ideias/`, `decisoes/`, …): every new folder would need a code change, while §4.1 allows any folder.
- **Obsidian's "Excluded files" setting, or an ignore file in the repo**: one more file to read on every call, and a second place to configure.
- **The same path rules for reads and writes**, the spec's first wording: one rule to explain, but `read_note` would refuse some notes `list_notes` shows, such as one whose path is over 200 characters, so the model couldn't read a note it was just shown.
- **Allowing the names Windows can't create**, with a row in spec §10: GitHub accepts them, but one note named "Por que Workers?" would stop `git pull` in the vault on Windows until it's renamed on GitHub.
- **`delete_note` under the write rules too**: one set of rules for every tool that changes the repo, but a note whose name breaks them couldn't be deleted through MCP, though deleting it is how to fix the problem.

## Consequences

- Moving a note to Obsidian's trash takes it out of the list, and from PR 3 out of search.
- A note can't live in a folder whose name starts with a dot: it would exist in the repo but never be listed or found.
- No tool reaches a file that isn't a note: `.obsidian/`, `.trash/` and `.github/` are out of reach through MCP, so `write_note` can't create a note the list would never show.
- A note whose path is over 200 characters, or has a backslash, a control character or a name Windows can't create, can be read and deleted through MCP, but not written or edited (spec §10). Claude can rename one: read it, write its text under a valid name, then delete the old one, each step approved in the app.
- When the model picks a name Windows refuses, the error says what to avoid, and the model can choose another name without asking me.
- Two names that differ only in case, such as `Ideias/` and `ideias/`, are still allowed, and they clash on Windows. So do names too long for Windows (spec §10).
- A note made outside MCP in a folder named COM¹ to LPT³ at the top makes a pull fail on Windows. When the same pull brings files that sort before that folder, it stops halfway, and deleting the note isn't enough: those files need undoing by hand before the next pull works (spec §10).

## Revisit when

A real note gets hidden, a file that isn't a note shows up in the list or in search, the notes stop being checked out on Windows, or a new Git for Windows or another Windows version refuses other names (test them again the same way).
