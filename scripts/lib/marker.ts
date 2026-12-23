/**
 * What marks the ideas measure.ts writes into the real notes (spec §11.2). With it, the script can
 * find and delete every one it wrote, even after a crash, and the eval can refuse to run while any of
 * them is in the notes or in search. Everything about their names and text is here, in one place.
 */

/** How every measurement idea's title starts. */
export const MEASUREMENT_TITLE = "Medição automática do cerebro-mcp";

/**
 * The slug save_idea makes of that title (spec §3), which every measurement idea's path holds. The
 * scripts don't import the Worker's code, so a test checks this against the Worker's slugify.
 */
export const MEASUREMENT_SLUG = "medicao-automatica-do-cerebro-mcp";

/** The sentence every measurement idea's text starts with. */
export const MEASUREMENT_SENTENCE = "Ideia criada por scripts/measure.ts para medir a busca; ele a apaga no fim.";

/**
 * The path save_idea gives run <n> of measurement <id>: ideias/<date>-<slug of the title>.md, with -2
 * and up when the name is taken (spec §3). The id and the run are captured, in that order.
 */
const MEASUREMENT_PATH = new RegExp(`^ideias/\\d{4}-\\d{2}-\\d{2}-${MEASUREMENT_SLUG}-([0-9a-f]{6})-rodada-(\\d+)(?:-\\d+)?\\.md$`);

/** A new measurement's id: 6 random hex digits, which every title and text it writes holds. */
export function newMeasurementId(): string {
	return crypto.randomUUID().slice(0, 6);
}

/** The title of run `n`'s idea. */
export function ideaTitle(id: string, n: number): string {
	return `${MEASUREMENT_TITLE} ${id} rodada ${n}`;
}

/** The text of run `n`'s idea, which its searches look for too: MEASUREMENT_SENTENCE, then the run. */
export function ideaText(id: string, n: number): string {
	return `${MEASUREMENT_SENTENCE} Rodada ${n} da medição ${id}.`;
}

/** The whole note save_idea writes for run `n`'s idea: its title as a heading, a blank line, then its text (spec §3). */
export function ideaNote(id: string, n: number): string {
	return `# ${ideaTitle(id, n)}\n\n${ideaText(id, n)}\n`;
}

/**
 * Whether `path` is a measurement idea's, by its name alone. The eval goes by this: refusing to run
 * takes nothing away, and a measurement idea deleted minutes ago is still in search with no text to read.
 */
export function isMeasurementIdea(path: string): boolean {
	return MEASUREMENT_PATH.test(path);
}

/**
 * Whether the note at `path`, whose text is `text`, is a measurement idea exactly as measure.ts wrote
 * it: a measurement idea's path, and the very note save_idea writes for that id and run. measure.ts
 * deletes nothing else, so neither one of my notes with such a name nor an idea I changed is lost.
 */
export function isUntouchedMeasurementIdea(path: string, text: string): boolean {
	const [, id, run] = MEASUREMENT_PATH.exec(path) ?? [];
	return id !== undefined && run !== undefined && text === ideaNote(id, Number(run));
}
