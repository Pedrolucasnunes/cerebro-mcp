/**
 * The token in a request's `Authorization: Bearer <token>` header, or undefined when there isn't one.
 * As HTTP defines it, the scheme's case doesn't matter ("bearer" works too) and one or more spaces
 * come before the token. The whole value must be just that: anything after the token, or two
 * Authorization headers (which arrive joined by a comma), gives undefined.
 */
export function bearerToken(request: Request): string | undefined {
	return /^Bearer +(\S+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
}

/**
 * Compares what a request sent with a secret, in constant time: how long it takes doesn't depend on
 * how many leading characters match, so the secret can't be guessed one character at a time.
 * This is the pattern from Cloudflare's docs ("Protect against timing attacks").
 */
export function isSameSecret(sent: string, secret: string): boolean {
	const encoder = new TextEncoder();
	const sentBytes = encoder.encode(sent);
	const secretBytes = encoder.encode(secret);
	// timingSafeEqual throws when the lengths differ. Comparing `sent` with itself in that case takes
	// about as long as a real comparison, so the answer comes back just as fast; negated, it's false.
	return sentBytes.byteLength === secretBytes.byteLength
		? crypto.subtle.timingSafeEqual(sentBytes, secretBytes)
		: !crypto.subtle.timingSafeEqual(sentBytes, sentBytes);
}

/**
 * Whether `header`, the `X-Hub-Signature-256` of a webhook delivery, is GitHub's signature of `body`
 * with `secret`. As GitHub's docs describe it ("Validating webhook deliveries"), the signature is
 * "sha256=" followed by the HMAC-SHA256 of the raw body, keyed with the webhook's secret, in hex. Only
 * someone who knows the secret can make it, so only GitHub can trigger indexing (spec §7). The header
 * is compared in constant time, like every secret here. Without a header (null), nothing is valid.
 * `secret` must not be empty: the runtime refuses an empty HMAC key, and the route never gets this far
 * without WEBHOOK_SECRET.
 */
export async function hasValidSignature(body: BufferSource, header: string | null, secret: string): Promise<boolean> {
	if (header === null) {
		return false;
	}
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
	return isSameSecret(header, `sha256=${digest.toHex()}`);
}
