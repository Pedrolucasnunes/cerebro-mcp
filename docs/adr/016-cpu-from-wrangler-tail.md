# ADR 016: Each request's CPU time comes from `wrangler tail`, read in memory by a script

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-24 |

## Context

PR 3's manual test left two questions in spec §10:
- which requests go over the Free plan's 10 ms of CPU;
- whether the requests that last minutes are `subscriptions/listen`.

Metrics can't answer them. It shows quantiles, which filters can narrow by data center or status, for example, but its docs name no filter by path or by header.

On 2026-12-24 I ran `npx wrangler tail cerebro-mcp --format json` and asked the Claude app to list the notes. Each request came with its CPU time and its duration, and its `Mcp-Method` and `Mcp-Name` headers said what it was:

| mcp-method | mcp-name | cpuTime | wallTime |
|---|---|---|---|
| server/discover | | 21 ms | 22 ms |
| server/discover | | 13 ms | 13 ms |
| tools/call | list_notes | 41 ms | 426 ms |
| server/discover | | 3 ms | 3 ms |

`server/discover` runs no tool, and it still went from 21 ms to 3 ms. So the cost may be the Worker warming up, not the request, and telling the two apart takes the order the requests came in.

Each event in the tail also has the request's other headers and the client's IP address.

## Decision

`scripts/tail.ts` runs `wrangler tail --format json` on my computer, during a guided session, and reads its output in memory.

- **It copies a fixed list of fields from each request and drops the rest of the event:** when it started, the method, the path without the query, the `Mcp-Method`, `Mcp-Name`, `MCP-Protocol-Version` and `User-Agent` headers, the data center, the CPU time, the duration and the outcome. A header nobody thought of stays out on its own.
- **It never shows the token.** It says only whether `Authorization` came as `REDACTED`. Cloudflare's docs say that header's value is hidden in Tail Workers and in stored logs, but don't say so for `wrangler tail`. If it ever comes with its value, the script warns and ends with an error.
- **It writes nothing to disk,** and it turns off the log that wrangler keeps there.
- **It prints a line per request and, on Ctrl+C, four tables:** the CPU of each kind of request, the ones over 10 ms, the ones over 60 seconds, and the CPU in the order the requests came, with the pauses marked. The last one is what tells the Worker warming up from a request that always costs that much.

Invocation logs, traces and Issues stay off.

## Alternatives considered

- **Invocation logs on for a few days:** they'd cover real use, not just a session. But Cloudflare would keep each request's URL and headers for up to 7 days, and its docs warn that "Logs can retain client IP addresses in headers such as `cf-connecting-ip`". Today a log event carries the request's URL but no header, and only indexing writes any (spec §7). It would also take one PR to turn them on and another to turn them off.
- **The tail in a file, read afterwards:** the same data, but with every header and my IP address on disk until I delete it.
- **Traces:** they have each request's CPU time, but also its full URL. None of their automatic attributes is an MCP header, so naming the tool would take a custom span in `src/`.
- **A `console.log` of our own with the time a request took:** in a deployed Worker, the clock moves only "after I/O occurs", so it can't measure CPU.
- **Metrics alone:** nothing to build, but it doesn't say which request is which. Its "Cold starts" panel, which "counts invocations that started a new isolate", can still confirm what the session shows.

## Consequences

- Cloudflare stores nothing of the requests: "Real-time logs does not store Workers Logs". The script uses my `wrangler login`, so there's no new secret.
- It sees only what happens while it runs, and closing the window before the tables loses what it saw.
- A tail lasts about 6 hours, longer than a session: one created on 2026-12-26 at about 19:04 said it would expire at 01:04. The docs don't say how long it lasts.
- It can miss requests, so their number is worth comparing with Metrics' for the same period:
  - While the connection is down, it sees none. Wrangler warns and tries to reconnect 5 times, waiting 1, 2, 4, 8 and 16 seconds, and then gives up. The script prints the tables of what came before and ends with an error.
  - With a lot of traffic, Cloudflare leaves some out, and the script says so.
- A client on a 2025 protocol sends neither `Mcp-Method` nor `Mcp-Name`, so all its calls share one row, with both cells blank.
- The times are whole milliseconds. If the tail rounds them down, as the docs say Workers Logs does, a request shown at 10 ms can be a little over, and the table of the ones over 10 leaves it out.
- A session has a few calls of each kind: enough to see a pattern, not for a reliable percentile.
- It depends on how wrangler 4.168.0 lays out the events it prints. One it can't read gets a warning, without its content.
- If PR 5c happens, the same script checks its before and after.

## Revisit when

A question needs days of real use instead of a session, or a new version of wrangler prints the events another way.
