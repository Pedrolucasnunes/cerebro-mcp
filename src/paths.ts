/**
 * The path rules for every read and write (spec §3, ADR 009). Each function says why a tool can't
 * use a path, in words for the tool's answer, or gives undefined when it can.
 *
 * They are a first check, not the only one: every segment is also URL-encoded when the GitHub API
 * URL is built (github.ts), so no path can reach another endpoint.
 */
import { isNote } from "./notes";

/** The longest path a tool may write, in characters (spec §3). Reads have no limit. */
const MAX_WRITE_LENGTH = 200;

/** The characters Windows doesn't allow in a name. The backslash and control characters have rules of their own. */
const WINDOWS_CHARACTERS = /[<>:"|?*]/;

/**
 * The device names Git for Windows refuses, in any case and with any extension: "con.md" and
 * "Aux.old.md" are as reserved as CON. A space before the extension doesn't help: "con .md" too.
 * The ^ means only a name that starts with one counts, so "falcon.md" passes. The list is what
 * Git for Windows 2.50.1 refused when tested, and it accepted COM0 (ADR 009).
 */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[0-9]|conin\$|conout\$) *(\.|$)/i;

/**
 * Folder names refused at any level, matched whole:
 * - COM¹ to COM³ and LPT¹ to LPT³. Windows refused them only as a folder at the top of the repo
 *   when tested. Refusing them at any level is stricter on purpose: it's simpler to explain, and
 *   it costs nothing (ADR 009).
 * - git~1, the short name Windows gives to `.git`, which Git refuses at any level.
 * A note's own name ends in ".md", so it never matches: "com¹.md" and "git~1.md" are fine.
 */
const WINDOWS_FOLDERS = /^((com|lpt)[¹²³]|git~1)$/i;

/**
 * The answer for a name Windows can't create. It lists what this rule refuses, so a model creating
 * a note can choose a name that passes and try again on its own, without asking me (spec §3). A
 * note that already has such a name, made outside MCP, has no other name to choose.
 */
const WINDOWS_PROBLEM =
	'Windows can\'t create that name, and the notes are checked out on Windows too. A folder or file name there can\'t have < > : " | ? *, can\'t end in a space or a dot, and can\'t be CON, PRN, AUX, NUL, COM1 to COM9, LPT0 to LPT9, CONIN$ or CONOUT$, in any case and with any extension. A folder can\'t be COM¹, COM², COM³, LPT¹, LPT², LPT³ or GIT~1 either. To create a note, choose another name on your own, without asking, and try again. A note that already has such a name can be read or deleted, but not changed, through MCP';

/**
 * Why `read_note` can't read this path, or `delete_note` delete it. A tool reads only notes, but
 * every note `list_notes` can show: Git never makes a path with a leading "/" or an empty folder
 * name, so all of them pass.
 */
export function readProblem(path: string): string | undefined {
	if (!isNote(path)) {
		return 'it isn\'t a note: a note is a .md file, and no folder or file name in its path starts with "."';
	}
	if (path.startsWith("/")) {
		return "it must be relative, without a leading /";
	}
	if (path.split("/").includes("")) {
		return "it has an empty folder name (//)";
	}
	return undefined;
}

/**
 * Why a tool can't write this path: the read rules, plus the names that are trouble outside Git.
 * Git accepts long paths, backslashes, control characters and the names Windows refuses, but
 * Windows, Obsidian and people reading the list don't handle them well, so no tool creates them.
 */
export function writeProblem(path: string): string | undefined {
	const problem = readProblem(path);
	if (problem) {
		return problem;
	}
	// Counted in Unicode characters (code points), not bytes: "ç" or an emoji counts once.
	if ([...path].length > MAX_WRITE_LENGTH) {
		return `it's longer than ${MAX_WRITE_LENGTH} characters`;
	}
	if (path.includes("\\")) {
		return "it has a backslash (\\)";
	}
	// \p{Cc} is Unicode's set of control characters: a line break, a tab, a NUL, and so on.
	if (/\p{Cc}/u.test(path)) {
		return "it has a control character, such as a line break or a tab";
	}
	if (path.split("/").some(windowsRefuses)) {
		return WINDOWS_PROBLEM;
	}
	return undefined;
}

/**
 * True when Git for Windows can't create this folder or file name, or when it's a folder name the
 * rule refuses on purpose (`WINDOWS_FOLDERS`). The notes are checked out on Windows too, and a
 * `git pull` there fails at a name Git or Windows can't create.
 */
function windowsRefuses(name: string): boolean {
	return (
		WINDOWS_CHARACTERS.test(name) ||
		name.endsWith(" ") ||
		name.endsWith(".") ||
		WINDOWS_RESERVED.test(name) ||
		WINDOWS_FOLDERS.test(name)
	);
}
