import { describe, expect, it } from "vitest";
import { appendDecision } from "../src/decisions";

const entry = {
	project: "AprovaOAB MCP",
	date: "2026-11-25",
	decision: "v1 sem login",
	reason: "As provas e os gabaritos são públicos na FGV; o que é pago é o diagnóstico.",
};

/** A log with one entry, ending with a single line break. */
const log = "# Decisões: AprovaOAB MCP\n\n## 2026-11-24: plano grátis\n\nPara atrair os primeiros usuários.\n";

describe("appendDecision", () => {
	it("starts a new log with its title, then the entry", () => {
		expect(appendDecision(undefined, entry)).toBe(
			"# Decisões: AprovaOAB MCP\n\n## 2026-11-25: v1 sem login\n\nAs provas e os gabaritos são públicos na FGV; o que é pago é o diagnóstico.\n",
		);
	});

	it("gives an empty file the title too", () => {
		expect(appendDecision("\n", entry)).toBe(appendDecision(undefined, entry));
	});

	it("adds the entry at the end, after one blank line, and keeps what was there", () => {
		expect(appendDecision(log, entry)).toBe(
			`${log}\n## 2026-11-25: v1 sem login\n\nAs provas e os gabaritos são públicos na FGV; o que é pago é o diagnóstico.\n`,
		);
	});

	it.each([
		["no line break", log.trimEnd()],
		["extra blank lines", `${log}\n\n\n`],
	])("leaves one blank line before the entry when the log ends with %s", (_case, ending) => {
		expect(appendDecision(ending, entry)).toBe(appendDecision(log, entry));
	});

	it("keeps the heading on one line", () => {
		const result = appendDecision(undefined, { ...entry, decision: "v1\nsem   login" });

		expect(result).toContain("\n## 2026-11-25: v1 sem login\n");
	});

	it("keeps the reason's own lines", () => {
		const result = appendDecision(undefined, { ...entry, reason: "Primeiro motivo.\n\nSegundo motivo." });

		expect(result.endsWith("\n\nPrimeiro motivo.\n\nSegundo motivo.\n")).toBe(true);
	});
});
