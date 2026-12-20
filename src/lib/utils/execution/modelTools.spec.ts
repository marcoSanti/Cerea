import { describe, expect, it } from "vitest";
import { modelToolsOn } from "./modelTools";

describe("modelToolsOn", () => {
	it("reads what the model advertises when the user has no override", () => {
		expect(modelToolsOn({ id: "a", supportsTools: true }, {})).toBe(true);
		expect(modelToolsOn({ id: "a", supportsTools: false }, undefined)).toBe(false);
		expect(modelToolsOn({ id: "a" }, {})).toBe(false);
	});

	it("lets the user's switch win in both directions", () => {
		expect(modelToolsOn({ id: "a", supportsTools: true }, { a: false })).toBe(false);
		expect(modelToolsOn({ id: "a", supportsTools: false }, { a: true })).toBe(true);
	});

	it("keys a custom model's override by its base", () => {
		const custom = { id: "mine", customBase: { id: "base" }, supportsTools: false };
		expect(modelToolsOn(custom, { base: true })).toBe(true);
		expect(modelToolsOn(custom, { mine: true })).toBe(false);
	});

	it("counts an unknown model as tools off", () => {
		expect(modelToolsOn(undefined, { a: true })).toBe(false);
	});
});
