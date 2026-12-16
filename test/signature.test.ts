import { afterEach, describe, expect, it, vi } from "vitest";
import { hasValidSignature } from "../src/secrets";

// The test values in GitHub's docs ("Validating webhook deliveries"): with this secret, GitHub signs
// this body with exactly this header. Matching them means the check agrees with GitHub's own.
const SECRET = "It's a Secret to Everybody";
const BODY = "Hello, World!";
const SIGNATURE = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

function bytes(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

// Only GitHub, which knows WEBHOOK_SECRET, can trigger indexing (spec §5.2, §7).
describe("hasValidSignature", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("accepts the signature GitHub's docs give for their test values", async () => {
		expect(await hasValidSignature(bytes(BODY), SIGNATURE, SECRET)).toBe(true);
	});

	it.each([
		["no header", BODY, null, SECRET],
		["an empty header", BODY, "", SECRET],
		["the right header with another secret", BODY, SIGNATURE, "It's a Secret to Nobody"],
		["the right header for a body changed by one character", "Hello, World?", SIGNATURE, SECRET],
		["the digest without the sha256= prefix", BODY, SIGNATURE.slice("sha256=".length), SECRET],
		["the digest under the legacy sha1= prefix", BODY, SIGNATURE.replace("sha256=", "sha1="), SECRET],
		["a digest cut short", BODY, SIGNATURE.slice(0, -1), SECRET],
	])("refuses %s", async (_case, body, header, secret) => {
		expect(await hasValidSignature(bytes(body), header, secret)).toBe(false);
	});

	// A test can't measure timing reliably, so this checks that the signature goes through the
	// platform's constant-time comparison, for a wrong one of the same length and one of another length.
	it("compares the signature in constant time", async () => {
		const timingSafeEqual = vi.spyOn(crypto.subtle, "timingSafeEqual");

		for (const header of [SIGNATURE.replace(/.$/, "0"), "sha256=00"]) {
			timingSafeEqual.mockClear();

			expect(await hasValidSignature(bytes(BODY), header, SECRET), header).toBe(false);
			expect(timingSafeEqual, header).toHaveBeenCalledOnce();
		}
	});
});
