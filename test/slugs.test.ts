import { describe, expect, it } from "vitest";
import { slugify } from "../src/slugs";

describe("slugify", () => {
	it.each([
		["Cérebro MCP", "cerebro-mcp"],
		["AprovaOAB: plano grátis!", "aprovaoab-plano-gratis"],
		["  --Olá,   mundo--  ", "ola-mundo"],
		["ação & reação", "acao-reacao"],
		["ÁÉÍÓÚ ÇÃÕ", "aeiou-cao"],
		["v1.2 do plano", "v1-2-do-plano"],
		// "º" is a symbol of its own, not an "o" with an accent, so it becomes a "-".
		["Ideia nº 2", "ideia-n-2"],
		["!!!", ""],
		["", ""],
	])("turns %j into %j", (text, slug) => {
		expect(slugify(text)).toBe(slug);
	});

	it("cuts at 60 characters", () => {
		expect(slugify(`${"x".repeat(58)} yz`)).toBe(`${"x".repeat(58)}-y`);
	});

	it("drops a - left at the end by the cut", () => {
		expect(slugify(`${"x".repeat(59)} yz`)).toBe("x".repeat(59));
	});
});
