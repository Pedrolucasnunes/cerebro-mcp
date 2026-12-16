/**
 * Webhook deliveries shaped like the ones GitHub sends: its headers, a JSON body, and the signature
 * of that body in `X-Hub-Signature-256` (GitHub's docs: "Webhook events and payloads" and
 * "Validating webhook deliveries"). Signed with the test WEBHOOK_SECRET unless a test says otherwise.
 */
import type { PushCommit } from "../../src/push";
import { TEST_WEBHOOK_SECRET } from "./worker";

/** A delivery as a request: a test can change its headers or body before sending it. */
export interface Delivery {
	method: string;
	headers: Headers;
	body: string;
}

/**
 * A delivery of `event` with `payload` as its body: JSON for an object, as is for a string. Signed with
 * `secret`, the test WEBHOOK_SECRET by default.
 */
export async function delivery(event: string, payload: object | string, options: { secret?: string; contentType?: string } = {}): Promise<Delivery> {
	const body = typeof payload === "string" ? payload : JSON.stringify(payload);
	return {
		method: "POST",
		headers: new Headers({
			"Content-Type": options.contentType ?? "application/json",
			"User-Agent": "GitHub-Hookshot/7c1a2f3",
			"X-GitHub-Delivery": crypto.randomUUID(),
			"X-GitHub-Event": event,
			"X-GitHub-Hook-ID": "512345678",
			"X-GitHub-Hook-Installation-Target-ID": "887766554",
			"X-GitHub-Hook-Installation-Target-Type": "repository",
			"X-Hub-Signature-256": await signatureOf(body, options.secret ?? TEST_WEBHOOK_SECRET),
		}),
		body,
	};
}

/**
 * GitHub's signature of `body` with `secret`: "sha256=" and the HMAC-SHA256 of the body, in hex.
 * Computed here on its own, so the tests don't rely on the Worker's code to check the Worker.
 */
export async function signatureOf(body: string, secret: string): Promise<string> {
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
	return `sha256=${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The payload of a push of `commits` to `ref` (the notes branch by default), with the fields GitHub
 * sends. Each commit lists the paths it added, removed and modified.
 */
export function pushPayload(commits: Partial<PushCommit>[], ref = "refs/heads/test-branch") {
	const before = nextSha();
	const pushed = commits.map((commit) => {
		const id = nextSha();
		return {
			id,
			tree_id: nextSha(),
			distinct: true,
			message: "Edita notas",
			timestamp: "2026-12-15T10:30:00-03:00",
			url: `https://github.com/test-owner/test-notes/commit/${id}`,
			author: { name: "Teste", email: "teste@example.com", username: "test-owner" },
			committer: { name: "Teste", email: "teste@example.com", username: "test-owner" },
			added: commit.added ?? [],
			removed: commit.removed ?? [],
			modified: commit.modified ?? [],
		};
	});
	const after = pushed.at(-1)?.id ?? nextSha();
	return {
		ref,
		before,
		after,
		repository: { id: 900000001, name: "test-notes", full_name: "test-owner/test-notes", private: true, default_branch: "test-branch" },
		pusher: { name: "test-owner", email: "teste@example.com" },
		sender: { login: "test-owner", id: 100000001, type: "User" },
		created: false,
		deleted: false,
		forced: false,
		base_ref: null,
		compare: `https://github.com/test-owner/test-notes/compare/${before.slice(0, 12)}...${after.slice(0, 12)}`,
		commits: pushed,
		head_commit: pushed.at(-1) ?? null,
	};
}

/** The payload GitHub sends to a webhook right after it's created. */
export function pingPayload() {
	return {
		zen: "Keep it logically awesome.",
		hook_id: 512345678,
		hook: {
			type: "Repository",
			id: 512345678,
			name: "web",
			active: true,
			events: ["push"],
			config: { content_type: "json", insecure_ssl: "0", url: "https://cerebro.test/github-webhook" },
		},
		repository: { id: 900000001, name: "test-notes", full_name: "test-owner/test-notes", private: true },
		sender: { login: "test-owner", id: 100000001, type: "User" },
	};
}

/** Counts the commit shas made so far, so each one is different. */
let shas = 0;

/** A new 40-hex-character sha. */
function nextSha(): string {
	shas += 1;
	return shas.toString(16).padStart(40, "0");
}
