import { describe, expect, it } from "vitest";
import { TailReader, type TailedRequest, formatReport } from "../scripts/lib/tail.ts";

/**
 * Midnight on the day of the requests below, in the computer's own time zone: that's the one the script
 * shows, and it changes from one computer to the next (it's UTC in CI).
 */
const DAY = new Date(2026, 11, 24).getTime();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/**
 * A request's event as `wrangler tail` gets it, with private values that must never come out: every one
 * of them says PRIVATE or is an address. `headers` adds to its headers; undefined takes one away.
 */
function tailEvent(headers: Record<string, string | undefined> = {}, changes: Record<string, unknown> = {}) {
	return {
		wallTime: 426,
		cpuTime: 41,
		truncated: false,
		executionModel: "stateless",
		outcome: "ok",
		scriptVersion: { id: "PRIVATE-VERSION" },
		scriptName: "cerebro-mcp",
		exceptions: [],
		logs: [{ message: ["PRIVATE-LOG"], level: "log", timestamp: DAY }],
		eventTimestamp: DAY + 10 * HOUR + 2 * MINUTE + 12_034,
		event: {
			request: {
				url: "https://cerebro-mcp.example.workers.dev/mcp?cursor=PRIVATE-QUERY",
				method: "POST",
				headers: {
					authorization: "REDACTED",
					cookie: "PRIVATE-COOKIE",
					"cf-connecting-ip": "203.0.113.7",
					"x-real-ip": "203.0.113.7",
					"x-nobody-thought-of": "PRIVATE-HEADER",
					"mcp-method": "tools/call",
					"mcp-name": "list_notes",
					"mcp-protocol-version": "2026-07-28",
					"user-agent": "example-client/1.0",
					...headers,
				},
				cf: { colo: "IAD", city: "PRIVATE-CITY", latitude: "PRIVATE-LATITUDE" },
			},
			response: { status: 200 },
		},
		...changes,
	};
}

/** What `wrangler tail --format json` prints for `events`: each one as indented JSON, with nothing in between. */
function printed(...events: unknown[]): string {
	return events.map((event) => `${JSON.stringify(event, null, 4)}\n`).join("");
}

/** A reader that got `output`, and the lines it gave to print. */
function read(output: string): { reader: TailReader; lines: string[] } {
	const reader = new TailReader();
	return { reader, lines: reader.push(output) };
}

/** A request as the reader keeps it: a warm `list_notes`, started at 10:00:00, with `changes`. */
function request(changes: Partial<TailedRequest> = {}): TailedRequest {
	return {
		start: DAY + 10 * HOUR,
		method: "POST",
		path: "/mcp",
		mcpMethod: "tools/call",
		mcpName: "list_notes",
		protocolVersion: "2026-07-28",
		userAgent: "example-client/1.0",
		colo: "IAD",
		cpuMs: 8,
		wallMs: 400,
		outcome: "ok",
		authorization: "REDACTED",
		...changes,
	};
}

/** The part of a report under `title`, up to the next title. */
function section(report: string, title: string): string {
	const [, after] = report.split(`## ${title}\n\n`);
	expect(after, `the report has no "${title}"`).toBeDefined();
	return (after ?? "").split("\n\n## ")[0] ?? "";
}

describe("TailReader", () => {
	it("keeps the fields on its list, and nothing else of the event", () => {
		const { reader } = read(printed(tailEvent()));

		// toStrictEqual: one more field, even an undefined one, fails.
		expect(reader.requests).toStrictEqual([
			{
				start: DAY + 10 * HOUR + 2 * MINUTE + 12_034,
				method: "POST",
				path: "/mcp",
				mcpMethod: "tools/call",
				mcpName: "list_notes",
				protocolVersion: "2026-07-28",
				userAgent: "example-client/1.0",
				colo: "IAD",
				cpuMs: 41,
				wallMs: 426,
				outcome: "ok",
				authorization: "REDACTED",
			},
		]);
	});

	it("lets nothing private out: no query, no other header, no place and no address", () => {
		const { reader, lines } = read(printed(tailEvent()));
		const output = [...lines, formatReport(reader.requests)].join("\n");

		// The event is there, so the checks below look at something.
		expect(output).toContain("list_notes");
		expect(output).not.toContain("PRIVATE");
		expect(output).not.toContain("203.0.113.7");
	});

	it("shows a request on one line: when, where, its CPU, how long it took, how it ended, and what it was", () => {
		const { lines } = read(printed(tailEvent()));

		expect(lines).toEqual([
			"10:02:12.034  IAD  CPU   41 ms      426 ms  ok  POST /mcp tools/call list_notes  2026-07-28  example-client/1.0  auth REDACTED",
		]);
	});

	it("shows a dash for the version, the client and the data center a request came without", () => {
		const { request: sent, ...rest } = tailEvent({ "mcp-method": undefined, "mcp-name": undefined, "mcp-protocol-version": undefined, "user-agent": undefined }).event;
		const { lines } = read(printed(tailEvent({}, { event: { ...rest, request: { ...sent, cf: undefined } } })));

		expect(lines).toEqual(["10:02:12.034  -  CPU   41 ms      426 ms  ok  POST /mcp  -  -  auth REDACTED"]);
	});

	it.each([
		["REDACTED", "auth REDACTED"],
		[undefined, "no auth"],
		["Bearer PRIVATE-TOKEN", "auth NOT REDACTED"],
	])("says how authorization came, never its value: %s is %s", (value, shown) => {
		const { reader, lines } = read(printed(tailEvent({ authorization: value })));

		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatch(new RegExp(`  ${shown}$`));
		expect([...lines, formatReport(reader.requests)].join("\n")).not.toContain("PRIVATE");
	});

	it.each([1, 7, 1000])("puts events back together when wrangler's output comes in pieces of %i characters", (size) => {
		const second = tailEvent({ "mcp-name": "read_note" });
		// Wrangler prints events one after the other. Anything else it might print isn't one.
		const output = `Something wrangler says\n${printed(tailEvent())}\n${printed(second)}`;
		const whole = read(output);
		const reader = new TailReader();
		const lines: string[] = [];

		for (let i = 0; i < output.length; i += size) {
			lines.push(...reader.push(output.slice(i, i + size)));
		}

		expect(reader.requests.map((kept) => kept.mcpName)).toEqual(["list_notes", "read_note"]);
		expect(reader.requests).toEqual(whole.reader.requests);
		expect(lines).toEqual(whole.lines);
	});

	it("gives a request as soon as its event is complete", () => {
		const reader = new TailReader();
		const output = printed(tailEvent());

		expect(reader.push(output.slice(0, -3))).toEqual([]);
		expect(reader.push(output.slice(-3))).toHaveLength(1);
	});

	it("leaves out an event that isn't a request", () => {
		const { reader, lines } = read(printed(tailEvent({}, { event: { cron: "* * * * *", scheduledTime: DAY } })));

		expect({ requests: reader.requests, lines }).toEqual({ requests: [], lines: [] });
	});

	// With a lot of traffic the tail drops requests, and says so in an event of its own: without this
	// line, the tables would be missing requests and nobody would know.
	it("says when Cloudflare is leaving requests out of the tail", () => {
		const { lines } = read(printed(tailEvent({}, { event: { type: "overload", message: "PRIVATE-MESSAGE" } })));

		expect(lines).toEqual(["Cloudflare is leaving requests out of the tail: too many at once. The tables will miss them."]);
	});

	// Losing the connection for good is the likely one, and it ends the session: without this, nothing would say why.
	it("shows the error wrangler ends with, which it prints as a JSON string", () => {
		const { lines } = read(`${printed(tailEvent())}"Unable to reconnect to the tail for cerebro-mcp after 5 attempts."\n`);

		expect(lines.slice(1)).toEqual(['wrangler: "Unable to reconnect to the tail for cerebro-mcp after 5 attempts."']);
	});

	// If a new version of wrangler printed each event on one line, showing that line would show every header.
	it("prints no other line it doesn't know", () => {
		const { lines } = read(`Something wrangler says\n${JSON.stringify(tailEvent())}\n`);

		expect(lines).toEqual([]);
	});

	it.each([
		["isn't JSON", '{\n    "ip": "203.0.113.7", PRIVATE\n}\n'],
		["has no CPU time", printed(tailEvent({}, { cpuTime: undefined }))],
		["has no duration", printed(tailEvent({}, { wallTime: null }))],
		["has no start time", printed(tailEvent({}, { eventTimestamp: null }))],
		// A date can't be over 8.64e15 ms from 1970, and showing one that is throws: it would end the script without its tables.
		["starts at an impossible date", printed(tailEvent({}, { eventTimestamp: 1.8e18 }))],
		["ends at an impossible date", printed(tailEvent({}, { wallTime: 1e16 }))],
		["has a URL that isn't one", printed(tailEvent({}, { event: { request: { url: "PRIVATE", method: "POST", headers: {} } } }))],
		["was cut short by the next one", `{\n    "ip": "203.0.113.7",\n${printed(tailEvent({}, { event: null }))}`],
	])("says so, without showing it, when an event %s, and goes on to the next", (_, broken) => {
		const { reader, lines } = read(broken + printed(tailEvent()));

		expect(lines[0]).toBe("An event couldn't be read, so a request may be missing here.");
		expect(lines.slice(1)).toEqual(read(printed(tailEvent())).lines);
		expect(reader.requests).toHaveLength(1);
	});

	// The Worker's URL is public, so anyone can choose what these headers say. An escape sequence in one
	// could clear the screen or rewrite the lines above it.
	it("prints no control character a client sent, in any of the four headers it shows", () => {
		const { reader, lines } = read(
			printed(tailEvent({ "mcp-method": "a\u001b[2J", "mcp-name": "b\nc", "mcp-protocol-version": "d\u009b2J", "user-agent": "e\u001b[2Jf" })),
		);

		expect(lines[0]).toContain("  POST /mcp a?[2J b?c  d?2J  e?[2Jf  auth");
		expect(formatReport(reader.requests)).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
	});
});

describe("formatReport", () => {
	it("says how many requests it saw, and when, to compare with Metrics", () => {
		const report = formatReport([
			request({ start: DAY + 10 * HOUR + 5 * SECOND }),
			// Longer than the one above, so the last request to start isn't the last to end.
			request({ start: DAY + 10 * HOUR, wallMs: 90 * SECOND }),
		]);
		const compare = "The tail can miss some: compare the number with Metrics, for the same period.";

		expect(report.split("\n")[0]).toBe(`2 requests, from 2026-12-24 10:00:00 to 2026-12-24 10:01:30. ${compare}`);
		expect(formatReport([request({ wallMs: 2 * SECOND })]).split("\n")[0]).toBe(
			`1 request, from 2026-12-24 10:00:00 to 2026-12-24 10:00:02. ${compare}`,
		);
	});

	it("gives each kind of request's count, minimum, median and maximum CPU, by path, method and tool", () => {
		const report = formatReport([
			request({ mcpMethod: "server/discover", mcpName: "", cpuMs: 21 }),
			request({ mcpMethod: "server/discover", mcpName: "", cpuMs: 3 }),
			request({ cpuMs: 41 }),
			request({ path: "/github-webhook", mcpMethod: "", mcpName: "", cpuMs: 6 }),
			request({ mcpMethod: "server/discover", mcpName: "", cpuMs: 13 }),
			// By nearest rank, as in spec §11.2, the median of two is the first: a CPU time that happened.
			request({ cpuMs: 9 }),
		]);

		expect(section(report, "CPU per kind of request")).toBe(
			[
				"| Path | mcp-method | mcp-name | Requests | Min | Median | Max |",
				"|---|---|---|---|---|---|---|",
				"| /github-webhook |  |  | 1 | 6 ms | 6 ms | 6 ms |",
				"| /mcp | server/discover |  | 3 | 3 ms | 13 ms | 21 ms |",
				"| /mcp | tools/call | list_notes | 2 | 9 ms | 9 ms | 41 ms |",
			].join("\n"),
		);
	});

	it("gives the same for the requests over 10 ms of CPU, where exactly 10 isn't over", () => {
		const report = formatReport([request({ cpuMs: 10 }), request({ cpuMs: 11 }), request({ cpuMs: 41 }), request({ mcpName: "read_note", cpuMs: 10 })]);

		expect(section(report, "Over 10 ms of CPU")).toBe(
			[
				"| Path | mcp-method | mcp-name | Requests | Min | Median | Max |",
				"|---|---|---|---|---|---|---|",
				"| /mcp | tools/call | list_notes | 2 | 11 ms | 11 ms | 41 ms |",
			].join("\n"),
		);
	});

	it("gives how long the requests over 60 seconds took, by what tells them apart, where exactly 60 isn't over", () => {
		const listen = { mcpMethod: "subscriptions/listen", mcpName: "", outcome: "canceled" };
		const report = formatReport([
			request({ ...listen, wallMs: 295_030 }),
			request({ ...listen, wallMs: 120_000 }),
			request({ ...listen, wallMs: 60_000 }),
			request({ ...listen, wallMs: 61_000, userAgent: "other-client/2" }),
		]);

		expect(section(report, "Over 60 seconds")).toBe(
			[
				"| Method | mcp-method | mcp-protocol-version | user-agent | Outcome | Requests | Min | Median | Max |",
				"|---|---|---|---|---|---|---|---|---|",
				"| POST | subscriptions/listen | 2026-07-28 | example-client/1.0 | canceled | 2 | 120.0 s | 120.0 s | 295.0 s |",
				"| POST | subscriptions/listen | 2026-07-28 | other-client/2 | canceled | 1 | 61.0 s | 61.0 s | 61.0 s |",
			].join("\n"),
		);
	});

	// This table says whether they're `subscriptions/listen`, and from what kind of client, so each of these
	// has to count. It can't tell Claude's own clients apart: they all send `Claude-User` (ADR 016).
	it("gives them a row each when any one of those differs", () => {
		const long = { mcpMethod: "subscriptions/listen", mcpName: "", wallMs: 61_000 };
		const report = formatReport([
			request(long),
			request({ ...long, method: "GET" }),
			request({ ...long, mcpMethod: "" }),
			request({ ...long, protocolVersion: "2025-11-25" }),
			request({ ...long, userAgent: "other-client/2" }),
			request({ ...long, outcome: "canceled" }),
		]);
		const time = "1 | 61.0 s | 61.0 s | 61.0 s";

		expect(section(report, "Over 60 seconds").split("\n").slice(2)).toEqual([
			`| GET | subscriptions/listen | 2026-07-28 | example-client/1.0 | ok | ${time} |`,
			`| POST |  | 2026-07-28 | example-client/1.0 | ok | ${time} |`,
			`| POST | subscriptions/listen | 2025-11-25 | example-client/1.0 | ok | ${time} |`,
			`| POST | subscriptions/listen | 2026-07-28 | example-client/1.0 | canceled | ${time} |`,
			`| POST | subscriptions/listen | 2026-07-28 | example-client/1.0 | ok | ${time} |`,
			`| POST | subscriptions/listen | 2026-07-28 | other-client/2 | ok | ${time} |`,
		]);
	});

	it("says so when no request is over a limit", () => {
		const report = formatReport([request()]);

		expect([section(report, "Over 10 ms of CPU"), section(report, "Over 60 seconds")]).toEqual(["None.", "None."]);
	});

	it("keeps a | that a client sent from adding a column", () => {
		const report = formatReport([request({ userAgent: "a|b", wallMs: 61_000 })]);

		expect(section(report, "Over 60 seconds")).toContain("| a\\|b |");
	});

	// The other tables lose the order, and whether the first request after a pause costs more is about it.
	describe("CPU in order", () => {
		const TITLE = "CPU in order, in ms";
		/** The table's row for `name`, without the kind's cells. */
		const row = (report: string, name: string): string | undefined =>
			section(report, TITLE)
				.split("\n")
				.find((line) => line.startsWith(`| /mcp | tools/call | ${name} | `))
				?.slice(`| /mcp | tools/call | ${name} | `.length, -" |".length);

		it("lists each kind's CPU in the order the requests started, not in the order they ended", () => {
			const report = formatReport([
				request({ start: DAY + 2 * SECOND, cpuMs: 9 }),
				request({ start: DAY, cpuMs: 41 }),
				request({ start: DAY + 3 * SECOND, mcpName: "read_note", cpuMs: 7 }),
				request({ start: DAY + 4 * SECOND, cpuMs: 8 }),
			]);

			expect([row(report, "list_notes"), row(report, "read_note")]).toEqual(["IAD 41 9 8", "IAD 7"]);
		});

		it("marks a pause of 10 minutes or more in every row, so each number is before it or after it", () => {
			const report = formatReport([
				request({ start: DAY, cpuMs: 41, wallMs: 1000 }),
				request({ start: DAY + 2 * SECOND, mcpName: "save_idea", cpuMs: 12, wallMs: 1000 }),
				// 10 minutes after the last answer.
				request({ start: DAY + 3 * SECOND + 10 * MINUTE, cpuMs: 38 }),
				request({ start: DAY + 5 * SECOND + 10 * MINUTE, mcpName: "delete_note", cpuMs: 5 }),
			]);

			expect([row(report, "list_notes"), row(report, "save_idea"), row(report, "delete_note")]).toEqual(["IAD 41 / 38", "IAD 12 /", "/ IAD 5"]);
		});

		it("doesn't mark a shorter one", () => {
			const report = formatReport([request({ start: DAY, cpuMs: 41, wallMs: 1000 }), request({ start: DAY + SECOND + 10 * MINUTE - 1, cpuMs: 8 })]);

			expect(row(report, "list_notes")).toBe("IAD 41 8");
		});

		it("counts a stream as activity until it ends", () => {
			const report = formatReport([
				request({ start: DAY, cpuMs: 41 }),
				request({ start: DAY + SECOND, mcpMethod: "subscriptions/listen", mcpName: "", wallMs: 5 * MINUTE }),
				// It starts after the stream and ends long before it.
				request({ start: DAY + 2 * SECOND, mcpName: "read_note", cpuMs: 7 }),
				// 12 minutes after the last request started, but 7 after the stream ended.
				request({ start: DAY + 2 * SECOND + 12 * MINUTE, cpuMs: 8 }),
			]);

			expect(row(report, "list_notes")).toBe("IAD 41 8");
		});

		it("names the data center first, and again wherever it changes", () => {
			const report = formatReport(
				["IAD", "IAD", "DFW", "DFW", "IAD"].map((colo, i) => request({ start: DAY + i * SECOND, colo, cpuMs: 10 + i })),
			);

			expect(row(report, "list_notes")).toBe("IAD 10 11 DFW 12 13 IAD 14");
		});
	});

	it("says authorization came as REDACTED in every request that sent one", () => {
		const report = formatReport([request(), request(), request({ path: "/github-webhook", authorization: "none" })]);

		expect(report.split("\n").at(-1)).toBe("authorization came as REDACTED in 2 of the 2 requests that sent it.");
	});

	it("warns when it didn't", () => {
		const report = formatReport([request(), request({ authorization: "NOT REDACTED" })]);

		expect(report.split("\n").at(-1)).toBe(
			"WARNING: authorization came without REDACTED in 1 of the 2 requests that sent it. This script doesn't show or keep it, but a plain `wrangler tail` prints it: don't run one on this Worker.",
		);
	});

	it("says no request sent it when none did", () => {
		const report = formatReport([request({ authorization: "none" })]);

		expect(report.split("\n").at(-1)).toBe("No request sent authorization.");
	});

	it("says just that when it saw no request", () => {
		expect(formatReport([])).toBe("No requests seen.");
	});
});
