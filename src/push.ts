/**
 * What a push changed, as GitHub's push event tells it: for each commit, the paths it added, removed
 * and modified (spec §5.2).
 */
import { isNote } from "./notes";

/** A commit in a push event: the paths it added, removed and modified. */
export interface PushCommit {
	added: string[];
	removed: string[];
	modified: string[];
}

/**
 * Every note the push's commits added, removed or modified, each once, in the order it first appears.
 * Added and removed count alike: whether a note is still there is for the branch to say, when the
 * webhook reads it, not for the push (ADR 011). Files that aren't notes are left out (spec §4.1).
 */
export function touchedNotes(commits: readonly PushCommit[]): string[] {
	// A Set keeps each path once, in the order it was first added.
	const notes = new Set<string>();
	for (const commit of commits) {
		for (const path of [...commit.added, ...commit.removed, ...commit.modified]) {
			if (isNote(path)) {
				notes.add(path);
			}
		}
	}
	return [...notes];
}
