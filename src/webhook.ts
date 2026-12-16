/**
 * GitHub's push webhook (spec §5.2): checks that GitHub signed the delivery, answers at once, and then
 * indexes the notes the push touched, each as it is on the branch now (ADR 011).
 *
 * Each answer says in words what happened: GitHub shows it in the webhook's "Recent Deliveries".
 */
import { z } from "zod";
import type { Env } from "./env";
import { MAX_NOTES_PER_REQUEST, syncNotes } from "./indexer";
import { logPushTooLarge } from "./log";
import { touchedNotes } from "./push";
import { hasValidSignature } from "./secrets";
import { MISSING_GITHUB_TOKEN, notesRepo } from "./tools/results";

/** The part of a push event's payload the webhook reads. GitHub sends much more, which is ignored. */
const PushEvent = z.object({
	/** The full name of what was pushed: "refs/heads/main" for the branch main. */
	ref: z.string(),
	/** The push's commits (at most 2,048), each with the paths it added, removed and modified. */
	commits: z.array(
		z.object({
			added: z.array(z.string()),
			removed: z.array(z.string()),
			modified: z.array(z.string()),
		}),
	),
});

/** Handles a delivery to /github-webhook. `secret` is WEBHOOK_SECRET, already known to be set. */
export async function handleWebhook(request: Request, env: Env, ctx: ExecutionContext, secret: string): Promise<Response> {
	// GitHub signs the body's exact bytes, so they're checked as they came, before anything parses them.
	const body = await request.arrayBuffer();
	if (!(await hasValidSignature(body, request.headers.get("X-Hub-Signature-256"), secret))) {
		return answer(401, "The signature doesn't match WEBHOOK_SECRET.");
	}

	const event = request.headers.get("X-GitHub-Event");
	if (event === "ping") {
		// GitHub sends a ping when the webhook is created: this 200 shows it reached the Worker, signed.
		return answer(200, "Pong. The signature matches WEBHOOK_SECRET.");
	}
	if (event !== "push") {
		return answer(202, "Ignored: only push events are indexed.");
	}

	const push = parsePush(body);
	if (push === undefined) {
		// What a webhook with the content type application/x-www-form-urlencoded sends.
		return answer(400, "Expected a push event in JSON. Set the webhook's content type to application/json.");
	}
	if (push.ref !== `refs/heads/${env.NOTES_BRANCH}`) {
		return answer(202, `Ignored: only pushes to ${env.NOTES_BRANCH} are indexed.`);
	}
	const notes = notesRepo(env);
	if (notes === undefined) {
		return answer(500, MISSING_GITHUB_TOKEN);
	}

	const touched = touchedNotes(push.commits);
	const batch = touched.slice(0, MAX_NOTES_PER_REQUEST);
	if (touched.length > batch.length) {
		logPushTooLarge(touched.length);
	}
	// GitHub waits at most 10 seconds for an answer, and indexing can take longer, so it runs after the
	// answer (ctx.waitUntil, up to 30 seconds). That's why a 202 doesn't mean it worked (spec §10).
	ctx.waitUntil(syncNotes({ notes, ai: env.AI, vectors: env.VECTORS }, batch));
	return answer(
		202,
		touched.length > batch.length ? `Notes to index: ${batch.length} of ${touched.length}. Run the reindex for the rest.` : `Notes to index: ${batch.length}.`,
	);
}

/** The push event in `body`, or undefined when the body isn't the JSON of one. */
function parsePush(body: ArrayBuffer): z.infer<typeof PushEvent> | undefined {
	try {
		return PushEvent.safeParse(JSON.parse(new TextDecoder().decode(body))).data;
	} catch {
		// Not JSON at all.
		return undefined;
	}
}

/** A plain-text answer. */
function answer(status: number, text: string): Response {
	return new Response(text, { status });
}
