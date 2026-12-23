import { describe, expect, it } from "vitest";
import { percentile } from "../scripts/lib/percentiles.ts";

// By nearest rank (spec §11.2): of n times in order, the p-th percentile is the one at position
// ⌈p/100 × n⌉. So every number in the table is a time that really happened.
describe("percentile", () => {
	it("gives the 5th, the 9th and the 10th of ten times for p50, p90 and the maximum", () => {
		// Out of order, and with 100 among them: sorted as text, 100 would come right after 10.
		const times = [70, 10, 100, 40, 90, 20, 60, 30, 80, 50];

		expect([percentile(times, 50), percentile(times, 90), percentile(times, 100)]).toEqual([50, 90, 100]);
	});

	it("rounds the position up when there are fewer times", () => {
		// ⌈0.5 × 3⌉ = 2nd, and ⌈0.9 × 3⌉ = 3rd.
		expect([percentile([30, 10, 20], 50), percentile([30, 10, 20], 90)]).toEqual([20, 30]);
	});

	it("gives the only time there is", () => {
		expect([percentile([7], 50), percentile([7], 90), percentile([7], 100)]).toEqual([7, 7, 7]);
	});

	it("leaves the times it was given in their order", () => {
		const times = [3, 1, 2];

		percentile(times, 50);

		expect(times).toEqual([3, 1, 2]);
	});

	it("has none without times", () => {
		expect(percentile([], 50)).toBeUndefined();
	});
});
