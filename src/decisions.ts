/** One decision, as `record_decision` gets it, with the date it's recorded on (YYYY-MM-DD). */
export interface Decision {
	project: string;
	date: string;
	decision: string;
	reason: string;
}

/**
 * A project's decision log with one more entry at the end (spec §4.1, §5.5, ADR 007): the heading
 * `## YYYY-MM-DD: <decision>`, a blank line, and the reason. A new or empty log first gets its
 * title, `# Decisões: <project>`. Nothing that was there changes, except blank lines at the very
 * end: the new entry always comes after exactly one blank line.
 */
export function appendDecision(log: string | undefined, entry: Decision): string {
	const start = log?.trim() ? log.trimEnd() : `# Decisões: ${oneLine(entry.project)}`;
	return `${start}\n\n## ${entry.date}: ${oneLine(entry.decision)}\n\n${entry.reason.trim()}\n`;
}

/** A heading must be one line, so line breaks and runs of spaces become single spaces. */
function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}
