/**
 * The calendar date of `instant` in `timeZone`, as YYYY-MM-DD. The tools use TIMEZONE from
 * wrangler.jsonc (São Paulo), so an idea saved at 23:30 there gets that day's date, although in UTC
 * it's already the next day.
 */
export function dateIn(timeZone: string, instant: Date): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(instant);
	// Each part comes labeled, so the order a locale prints them in doesn't matter.
	const part = (type: "year" | "month" | "day") => parts.find((p) => p.type === type)?.value;
	return `${part("year")}-${part("month")}-${part("day")}`;
}
