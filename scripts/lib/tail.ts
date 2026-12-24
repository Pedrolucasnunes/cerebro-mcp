/**
 * What tail.ts does with the output of `wrangler tail --format json` (ADR 016): it puts the output back
 * together into events, copies a fixed list of fields from each request, and makes the lines and the
 * tables of them. It all stays in memory, because an event also holds every header of the request, the
 * client's IP address and where that is.
 */
import { percentile } from "./percentiles.ts";

/**
 * What it keeps of a request. The fields are copied one by one and the event is dropped, so a header
 * nobody thought of stays out on its own. Removing the private ones instead would let it through.
 */
export interface TailedRequest {
	/** When it started, in milliseconds since 1970. */
	start: number;
	method: string;
	/** The URL's path, without the query. */
	path: string;
	/** The Mcp-Method header, such as `tools/call`. Like the next four, "" when the request came without it. */
	mcpMethod: string;
	/** The Mcp-Name header: for `tools/call`, the tool's name. */
	mcpName: string;
	/** The MCP-Protocol-Version header. */
	protocolVersion: string;
	userAgent: string;
	/** The data center it reached, such as IAD. Each one has its own copies of the Worker. */
	colo: string;
	/** `cpuTime`: how long the CPU worked on it. */
	cpuMs: number;
	/** `wallTime`: from its start until nothing of it is left to run, with the waiting and what's in `waitUntil`. */
	wallMs: number;
	/** How it ended, such as `ok`, `canceled` or `exceededCpu`. */
	outcome: string;
	/** Whether the request had an Authorization header, and whether Cloudflare hid its value. */
	authorization: "REDACTED" | "NOT REDACTED" | "none";
}

/**
 * The parts of an event this reads. The names are those of TraceItem, in the Workers runtime's types.
 * It's JSON from outside, so nothing in it is taken for granted.
 */
interface TailEvent {
	eventTimestamp?: unknown;
	cpuTime?: unknown;
	wallTime?: unknown;
	outcome?: unknown;
	event?: { type?: unknown; request?: TailEventRequest } | null;
}

interface TailEventRequest {
	method?: unknown;
	url?: unknown;
	/** By name, in lowercase. */
	headers?: Record<string, unknown>;
	cf?: { colo?: unknown };
}

/**
 * Over this much CPU time, a request is over the Free plan's limit (spec §10). The tail gives whole
 * milliseconds. If it rounds down, as the docs say Workers Logs does, a 10 can be a little over too.
 */
const CPU_LIMIT_MS = 10;
/** Over this long, a request is one of spec §10's "Minutes-long requests". */
const LONG_MS = 60_000;
/** This long without any request is a pause, long enough to ask whether the Worker went cold. */
const PAUSE_MS = 10 * 60_000;

const UNREADABLE = "An event couldn't be read, so a request may be missing here.";
const LEFT_OUT = "Cloudflare is leaving requests out of the tail: too many at once. The tables will miss them.";

/** Reads wrangler's output as it comes, in pieces cut anywhere. */
export class TailReader {
	/** The requests so far, in the order they ended: an event comes when its request is over. */
	readonly requests: TailedRequest[] = [];
	/** The start of a line whose end hasn't come yet. */
	private unfinishedLine = "";
	/** The lines of the event being read, or undefined between two events. */
	private eventLines: string[] | undefined;

	/** Takes the next piece of the output. Gives the lines to print for the events it completes. */
	push(output: string): string[] {
		const lines = (this.unfinishedLine + output).split("\n");
		this.unfinishedLine = lines.pop() ?? "";
		return lines.flatMap((line) => this.readLine(line));
	}

	/**
	 * Wrangler prints each event as indented JSON, so only its first line is a lone `{` and only its last
	 * a lone `}`: the braces inside are indented.
	 */
	private readLine(line: string): string[] {
		const text = line.trimEnd();
		if (text === "{") {
			// A new event before the last one closed: that one was cut short.
			const cutShort = this.eventLines !== undefined;
			this.eventLines = [text];
			return cutShort ? [UNREADABLE] : [];
		}
		if (this.eventLines === undefined) {
			// Between events, only the error wrangler ends with is shown, and it comes as a JSON string. An event
			// has no line that starts with a quote: the ones inside are indented.
			return text.startsWith('"') ? [`wrangler: ${printable(text)}`] : [];
		}
		this.eventLines.push(text);
		if (text !== "}") {
			return [];
		}
		const event = this.eventLines.join("\n");
		this.eventLines = undefined;
		return this.readEvent(event);
	}

	private readEvent(json: string): string[] {
		let event: TailEvent;
		try {
			event = JSON.parse(json) as TailEvent;
		} catch {
			// The error isn't shown: its message quotes the JSON, and the JSON holds the headers.
			return [UNREADABLE];
		}
		if (event.event?.type === "overload") {
			return [LEFT_OUT];
		}
		if (!event.event?.request) {
			return [];
		}
		const request = toRequest(event, event.event.request);
		if (request === undefined) {
			return [UNREADABLE];
		}
		this.requests.push(request);
		return [formatRequest(request)];
	}
}

/** The fields to keep of a request's event, or undefined when it lacks one that the tables can't do without. */
function toRequest(event: TailEvent, request: TailEventRequest): TailedRequest | undefined {
	const { eventTimestamp: start, cpuTime: cpuMs, wallTime: wallMs } = event;
	const url = typeof request.url === "string" && URL.canParse(request.url) ? new URL(request.url) : undefined;
	if (typeof start !== "number" || typeof cpuMs !== "number" || typeof wallMs !== "number" || url === undefined) {
		return undefined;
	}
	// Showing an impossible date throws, which would end the script without its tables.
	if (Number.isNaN(new Date(start + wallMs).getTime())) {
		return undefined;
	}
	const headers = request.headers ?? {};
	return {
		start,
		method: printable(request.method),
		path: printable(url.pathname),
		mcpMethod: printable(headers["mcp-method"]),
		mcpName: printable(headers["mcp-name"]),
		protocolVersion: printable(headers["mcp-protocol-version"]),
		userAgent: printable(headers["user-agent"]),
		colo: printable(request.cf?.colo),
		cpuMs,
		wallMs,
		outcome: printable(event.outcome),
		authorization: authorizationOf(headers.authorization),
	};
}

/**
 * A text from an event, with "?" for each control character. The Worker's URL is public, so anyone can
 * send it a header, and an escape sequence in one could clear the terminal or rewrite its lines.
 */
function printable(value: unknown): string {
	return typeof value === "string" ? value.replace(/\p{Cc}/gu, "?") : "";
}

/** What to say of an Authorization header: never its value. */
function authorizationOf(value: unknown): TailedRequest["authorization"] {
	if (value === undefined) {
		return "none";
	}
	return value === "REDACTED" ? "REDACTED" : "NOT REDACTED";
}

/** A request on one line, with "-" for the version, the client or the data center it came without. */
function formatRequest(request: TailedRequest): string {
	const { method, path, mcpMethod, mcpName } = request;
	return [
		localTime(request.start).slice("2026-12-24 ".length),
		request.colo || "-",
		`CPU ${String(request.cpuMs).padStart(4)} ms`,
		`${String(request.wallMs).padStart(7)} ms`,
		request.outcome,
		[method, path, mcpMethod, mcpName].filter((part) => part !== "").join(" "),
		request.protocolVersion || "-",
		request.userAgent || "-",
		request.authorization === "none" ? "no auth" : `auth ${request.authorization}`,
	].join("  ");
}

/**
 * What to show at the end: how many requests, and when; then, in Markdown, the CPU time of each kind of
 * request, those over 10 ms, those over 60 seconds, and the CPU times in order; last, whether the token
 * was hidden.
 */
export function formatReport(requests: readonly TailedRequest[]): string {
	if (requests.length === 0) {
		return "No requests seen.";
	}
	const overCpu = requests.filter((request) => request.cpuMs > CPU_LIMIT_MS);
	const long = requests.filter((request) => request.wallMs > LONG_MS);
	return [
		formatPeriod(requests),
		`## CPU per kind of request\n\n${formatTable(requests, BY_KIND, CPU)}`,
		`## Over 10 ms of CPU\n\n${formatTable(overCpu, BY_KIND, CPU)}`,
		`## Over 60 seconds\n\n${formatTable(long, BY_CLIENT, DURATION)}`,
		`## CPU in order, in ms\n\n${formatInOrder(requests)}`,
		formatAuthorization(requests),
	].join("\n\n");
}

/**
 * How many requests there were, and from when to when. The tail misses the ones that come while its
 * connection is down, and the tables can't show that. Metrics counts every request, so the two numbers can.
 */
function formatPeriod(requests: readonly TailedRequest[]): string {
	const from = localTime(Math.min(...requests.map((request) => request.start)));
	const to = localTime(Math.max(...requests.map((request) => request.start + request.wallMs)));
	const seconds = "2026-12-24 10:02:12".length;
	return (
		`${requests.length} ${requests.length === 1 ? "request" : "requests"}, from ${from.slice(0, seconds)} to ${to.slice(0, seconds)}. ` +
		"The tail can miss some: compare the number with Metrics, for the same period."
	);
}

/** What puts requests in the same row: a table's first columns, and a request's cell in each. */
interface Grouping {
	columns: string[];
	cells: (request: TailedRequest) => string[];
}

const BY_KIND: Grouping = {
	columns: ["Path", "mcp-method", "mcp-name"],
	cells: (request) => [request.path, request.mcpMethod, request.mcpName],
};
const BY_CLIENT: Grouping = {
	columns: ["Method", "mcp-method", "mcp-protocol-version", "user-agent", "Outcome"],
	cells: (request) => [request.method, request.mcpMethod, request.protocolVersion, request.userAgent, request.outcome],
};

/** What a table measures, and how it shows it. */
interface Measure {
	of: (request: TailedRequest) => number;
	show: (ms: number) => string;
}

const CPU: Measure = { of: (request) => request.cpuMs, show: (ms) => `${ms} ms` };
const DURATION: Measure = { of: (request) => request.wallMs, show: (ms) => `${(ms / 1000).toFixed(1)} s` };

/** The requests by row, in the rows' alphabetical order. A row's name is its first cells, as Markdown. */
function groupRequests(requests: readonly TailedRequest[], { cells }: Grouping): { name: string; members: TailedRequest[] }[] {
	// In a table, a "|" would start another cell.
	const nameOf = (request: TailedRequest): string =>
		cells(request)
			.map((cell) => cell.replaceAll("|", "\\|"))
			.join(" | ");
	const names = [...new Set(requests.map(nameOf))].sort();
	return names.map((name) => ({ name, members: requests.filter((request) => nameOf(request) === name) }));
}

/** A row per group, with how many requests it has and their minimum, median and maximum. */
function formatTable(requests: readonly TailedRequest[], grouping: Grouping, { of, show }: Measure): string {
	if (requests.length === 0) {
		return "None.";
	}
	const lines = [
		`| ${grouping.columns.join(" | ")} | Requests | Min | Median | Max |`,
		`|${"---|".repeat(grouping.columns.length + 4)}`,
	];
	for (const { name, members } of groupRequests(requests, grouping)) {
		const times = members.map(of);
		// By nearest rank, as in spec §11.2, so it's a time that happened. A group always has a request, so
		// there is one: the 0 is only for the compiler.
		const median = percentile(times, 50) ?? 0;
		lines.push(`| ${name} | ${times.length} | ${show(Math.min(...times))} | ${show(median)} | ${show(Math.max(...times))} |`);
	}
	return lines.join("\n");
}

/**
 * Each kind's CPU times, in the order the requests started. The other tables lose that order, and
 * whether a request costs more because the Worker had been idle shows only in it.
 */
function formatInOrder(requests: readonly TailedRequest[]): string {
	const inOrder = [...requests].sort((a, b) => a.start - b.start);

	// The stretches between pauses. A stream counts as activity until it ends: it keeps the Worker in use.
	const stretches: TailedRequest[][] = [];
	let busyUntil = -Infinity;
	for (const request of inOrder) {
		if (request.start - busyUntil >= PAUSE_MS) {
			stretches.push([]);
		}
		stretches.at(-1)?.push(request);
		busyUntil = Math.max(busyUntil, request.start + request.wallMs);
	}

	const lines = [
		"A data center comes before its first number, and wherever it changes. A / is 10 minutes or more without any request.",
		"",
		`| ${BY_KIND.columns.join(" | ")} | CPU |`,
		`|${"---|".repeat(BY_KIND.columns.length + 1)}`,
	];
	for (const { name, members } of groupRequests(inOrder, BY_KIND)) {
		const parts: string[] = [];
		let colo: string | undefined;
		for (const [i, stretch] of stretches.entries()) {
			// Every row has every pause, even with nothing before or after it, so a number's side is never in doubt.
			if (i > 0) {
				parts.push("/");
			}
			for (const request of stretch.filter((one) => members.includes(one))) {
				if (request.colo !== colo) {
					colo = request.colo;
					parts.push(colo || "-");
				}
				parts.push(String(request.cpuMs));
			}
		}
		lines.push(`| ${name} | ${parts.join(" ")} |`);
	}
	return lines.join("\n");
}

/** Whether Cloudflare hid the token in every request that sent one. */
function formatAuthorization(requests: readonly TailedRequest[]): string {
	const sent = requests.filter((request) => request.authorization !== "none").length;
	const visible = requests.filter((request) => request.authorization === "NOT REDACTED").length;
	if (sent === 0) {
		return "No request sent authorization.";
	}
	if (visible === 0) {
		return `authorization came as REDACTED in ${sent} of the ${sent} requests that sent it.`;
	}
	return (
		`WARNING: authorization came without REDACTED in ${visible} of the ${sent} requests that sent it. ` +
		"This script doesn't show or keep it, but a plain `wrangler tail` prints it: don't run one on this Worker."
	);
}

/** A moment in the computer's own time zone: "2026-12-24 10:02:12.034". */
function localTime(ms: number): string {
	// toISOString() is always in UTC, so the moment is first moved by the zone's offset, in minutes.
	const offset = new Date(ms).getTimezoneOffset() * 60_000;
	return new Date(ms - offset).toISOString().replace("T", " ").replace("Z", "");
}
