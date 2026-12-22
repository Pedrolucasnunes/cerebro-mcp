/**
 * What marks the ideas measure.ts writes into the real notes (spec §11.2). With it, the script can
 * find and delete every one it wrote, even after a crash, and the eval can refuse to run while any of
 * them is in the notes or in search.
 */

/** How every measurement idea's title starts. */
export const MEASUREMENT_TITLE = "Medição automática do cerebro-mcp";

/**
 * The slug save_idea makes of that title (spec §3), which every measurement idea's path holds. The
 * scripts don't import the Worker's code, so a test checks this against the Worker's slugify.
 */
export const MEASUREMENT_SLUG = "medicao-automatica-do-cerebro-mcp";

/** The sentence every measurement idea's text starts with. Only an idea that has it is ever deleted. */
export const MEASUREMENT_SENTENCE = "Ideia criada por scripts/measure.ts para medir a busca; ele a apaga no fim.";

/**
 * save_idea's paths: ideias/<date>-<slug>.md, or with -2 and up when the name is taken (spec §3). A
 * measurement idea's slug starts with MEASUREMENT_SLUG and goes on with the measurement's id.
 */
const MEASUREMENT_PATH = new RegExp(`^ideias/\\d{4}-\\d{2}-\\d{2}-${MEASUREMENT_SLUG}-`);

/** Whether `path` is a measurement idea's: in ideias/, named after a measurement title. */
export function isMeasurementIdea(path: string): boolean {
	return MEASUREMENT_PATH.test(path);
}
