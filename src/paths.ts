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

/**
 * Why `read_note` can't read this path. A tool reads only notes, but every note `list_notes` can
 * show: Git never makes a path with a leading "/" or an empty folder name, so all of them pass.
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
 * Why a tool can't write this path: the read rules, plus three more. Git accepts long paths,
 * backslashes and control characters, but Windows, Obsidian and people reading the list don't handle
 * them well, so no tool creates them.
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
	return undefined;
}
