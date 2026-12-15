import { describe, expect, it } from "vitest";
import { vectorIds } from "../src/indexer";

// A note's vectors are "<first 12 bytes of SHA-256(path), in hex>:<chunk number>" (spec §4.2). The
// hashes below were computed apart, with Node's crypto, not with the code under test.
describe("vectorIds", () => {
	it("gives a note 40 ids, one per possible chunk, numbered from 0", async () => {
		const ids = await vectorIds("decisoes/aprovaoab-mcp.md");

		expect(ids).toHaveLength(40);
		expect(ids[0]).toBe("a8ebe0fb568aa29cd409a854:0");
		expect(ids[1]).toBe("a8ebe0fb568aa29cd409a854:1");
		expect(ids[39]).toBe("a8ebe0fb568aa29cd409a854:39");
	});

	it("hashes the path's UTF-8 bytes, accents included", async () => {
		const ids = await vectorIds("estudos/ação.md");

		expect(ids[0]).toBe("4dc1e7d73b8d735df0874d70:0");
	});

	// Vectorize caps an id at 64 bytes, and a note's path can be much longer.
	it("stays within Vectorize's 64 bytes, however long the path", async () => {
		const ids = await vectorIds(`${"pasta-com-nome-longo/".repeat(20)}nota.md`);

		for (const id of ids) {
			expect(new TextEncoder().encode(id).byteLength, id).toBeLessThanOrEqual(64);
		}
	});
});
