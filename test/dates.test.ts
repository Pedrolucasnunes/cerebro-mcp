import { describe, expect, it } from "vitest";
import { dateIn } from "../src/dates";

describe("dateIn", () => {
	it.each([
		// São Paulo is UTC−3 all year, so its day starts at 03:00 UTC.
		["2026-11-25T02:59:59Z", "America/Sao_Paulo", "2026-11-24"],
		["2026-11-25T03:00:00Z", "America/Sao_Paulo", "2026-11-25"],
		// The same instant on another day, in another zone: the zone decides.
		["2026-11-25T02:59:59Z", "UTC", "2026-11-25"],
		// Month and day keep two digits.
		["2026-01-05T12:00:00Z", "America/Sao_Paulo", "2026-01-05"],
	])("%s in %s is %s", (instant, timeZone, date) => {
		expect(dateIn(timeZone, new Date(instant))).toBe(date);
	});
});
