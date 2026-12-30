# ADR 017: The server doesn't offer to announce changes to its tool list

| | |
|---|---|
| **Status** | Proposed |
| **Date** | 2026-12-29 |

## Context

An MCP server says whether it will tell its clients when its tools change: "`listChanged` indicates whether the server will emit notifications when the list of available tools changes". The SDK's `McpServer` declares `tools: { listChanged: true }` by default once it has tools, so Cérebro did too. But our tools change only in a deploy, and nothing in the Worker ever sends that notification.

On the 2026-07-28 protocol, a client waits for it on a request of its own, `subscriptions/listen`, which the server keeps open until the client goes away. In PR 5b's session, on 2026-12-28, all 9 requests that took over 60 seconds were such streams, from 84 to 244 seconds (spec §10). They cost little CPU, but they hide how long the other requests take: Metrics showed a P99 of 295 seconds for a day that included PR 3's test.

## Decision

`createServer` declares `tools: { listChanged: false }`. The SDK then ends any `subscriptions/listen` at once. It sends an acknowledgment that agrees to announce nothing, and then the answer that MCP calls a graceful closure. The tools and their answers stay the same.

It goes straight to the live server, and I check the clients after the deploy (see Consequences).

## Alternatives considered

- **Keep `true`:** nothing new can go wrong. But the server keeps promising a notification it never sends, and the streams keep hiding the durations in Metrics.
- **Send the notification for real:** after a deploy, something would have to reach the streams still open on the previous version. The Worker shares nothing between requests, so that would take something like a Durable Object, for tools that change only when I merge a PR.
- **Try it first on a throwaway Worker,** which was the plan in spec §12. The daily request limit is the whole account's, so a loop there would take Cérebro down just the same. Only I use Cérebro, `npx wrangler rollback` undoes the change, and the "before" already exists: PR 5b's session.

## Consequences

**The risk was a client that opens the stream again each time it ends, in a loop.** Each time is a request, and the Free plan gives the whole account 100,000 a day: past that, Cloudflare answers with error 1027 in Cérebro's place, until midnight UTC. MCP says that a client may take a stream that closes without an answer as "a trigger to reconnect", and this one closes with an answer. But that's the protocol, not what each client does. So I checked both Claudes on the live server on 2026-12-29, right after the deploy, and neither opened the stream at all:

| Client | With `true` | With `false` |
|---|---|---|
| The SDK's client | Opens the stream, if it was asked to follow changes | Doesn't open it. When a test opens the stream anyway, it ends at once, with an answer (`test/listen.test.ts`) |
| Claude Code | In PR 5b's session, its streams lasted about 240 seconds each, and it opened the next one about 1.5 seconds later. Its docs say that, if the stream keeps closing, it "can wait about six hours before the next try, or stop trying for that connection". By its own log, it does that after opening the stream again 5 times | 8 conversations on version 2.1.358, in VS Code, and no stream. Its log says the stream is "skipped if the server advertises no listChanged capability", so `false` counts as that |
| Claude in the browser | In the same session, 4 messages, and 6 streams within an hour, of 84 to 244 seconds | 6 messages, each in a new conversation, and no stream |

I used one client at a time, with `scripts/tail.ts` open for about 40 minutes. It saw 49 requests, all of them `ok`: 21 `server/discover`, 15 `tools/list` and 13 `list_notes`. The longest took 612 ms, and Claude Code's 23 match its own log one to one. While I sent nothing, nothing arrived either: for up to 6.8 minutes with the browser, and 8.4 with Claude Code.

- **A conversation that's open during a deploy may keep the old tools until it connects again** (spec §10). That could happen with `true` too, since the notification never came. But Claude Code's log says it fetches the tools again each time it opens the stream, and now it doesn't open it. I don't know if that ever helped: in PR 5b's session, no `tools/list` reached the Worker when Claude Code opened the stream again. The check didn't cover this case.
- **The result is about those two clients, on that day.** Anthropic can change them without notice, a client can wait hours before the next try, and I didn't check the phone or the desktop app. The number of requests in Metrics is what would show a loop later: one of just a request a minute would add 1,440 a day, and Metrics counted 97 in all in the 24 hours before I read it on 2026-12-28 (spec §10.1).

## Revisit when

The number of requests in Metrics jumps, which could be a client opening the stream in a loop; requests of minutes show up again; or the tools start to change without a deploy.
