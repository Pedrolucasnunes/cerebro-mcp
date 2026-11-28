/**
 * A Markdown heading of the given level ("#" for 1, "##" for 2). A heading is one line, so line
 * breaks and runs of spaces in the text become single spaces.
 */
export function heading(level: number, text: string): string {
	return `${"#".repeat(level)} ${text.replace(/\s+/g, " ").trim()}`;
}
