/**
 * Percentiles by nearest rank (spec §11.2): of n times in order, the p-th percentile is the one at
 * position ⌈p/100 × n⌉, counting from 1. With 10 times, p50 is the 5th, p90 the 9th and p100 the 10th,
 * the maximum. So every number it gives is a time that really happened, where interpolating between
 * two times would make one up.
 */

/** The p-th percentile of `times`, for a `p` from 1 to 100; undefined when there are no times. */
export function percentile(times: readonly number[], p: number): number | undefined {
	// A sorted copy, compared as numbers: sort() on its own compares them as text, so 100 before 20.
	const sorted = [...times].sort((a, b) => a - b);
	// p × n first, a whole number, so the division is exact whenever the position is.
	return sorted[Math.ceil((p * sorted.length) / 100) - 1];
}
