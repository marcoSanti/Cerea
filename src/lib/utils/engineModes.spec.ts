import { describe, expect, it } from "vitest";
import { hasCustomAgents, inUnusualMode, usualMode } from "./engineModes.ts";

const PLAN = [{ id: "plan", label: "Plan", description: "" }];

describe("which modes go beside the permission step", () => {
	it("knows only opencode, or an unnamed engine, has custom agents", () => {
		expect(["opencode", "acp:opencode", undefined].map(hasCustomAgents)).toEqual([
			true,
			true,
			true,
		]);
		expect(["acp:goose", "acp:mistral-vibe", "acp:claude"].map(hasCustomAgents)).toEqual([
			false,
			false,
			false,
		]);
	});

	it.each([
		["acp:@mistralai/mistral-vibe", "ask"],
		["acp:goose", "approve"],
		["acp:claude", "default"],
	])("%s normally sits in %s", (provider, mode) => {
		expect(usualMode(provider)).toBe(mode);
		for (const normal of [mode, "build", "plan", null]) {
			expect(inUnusualMode(provider, normal, [])).toBe(false);
		}
		expect(inUnusualMode(provider, "chat", [])).toBe(true);
	});

	it("counts plan where the engine lists a plan mode of its own", () => {
		expect(inUnusualMode("acp:claude", "plan", PLAN)).toBe(true);
	});
});
