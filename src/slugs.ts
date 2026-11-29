/** The longest slug, in characters (spec §3). */
const MAX_SLUG_LENGTH = 60;

/**
 * A slug for a file name (spec §3): lowercase, accents removed, anything that isn't a letter or a
 * digit turned into "-", repeated "-" collapsed, at most 60 characters, and no "-" at either end.
 * It can come out empty ("!!!", say): each tool decides what to do then.
 */
export function slugify(text: string): string {
	return (
		text
			.toLowerCase()
			// NFD splits "ã" into "a" and a combining tilde; the next line removes combining marks (\p{M}).
			.normalize("NFD")
			.replace(/\p{M}/gu, "")
			// One "-" for each run of anything else, so repeated "-" never appear.
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "")
			.slice(0, MAX_SLUG_LENGTH)
			// The cut can leave a "-" at the end.
			.replace(/-$/, "")
	);
}
