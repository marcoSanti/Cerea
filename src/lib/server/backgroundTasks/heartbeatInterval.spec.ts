import { describe, expect, it } from "vitest";
import { heartbeatIntervalMs } from "./heartbeatInterval";

describe("heartbeatIntervalMs", () => {
	it("keeps the 10 s beat for the production stale window", () => {
		expect(heartbeatIntervalMs(2 * 60_000)).toBe(10_000);
	});
	it("beats several times inside a short stale window (the e2e one is 3 s)", () => {
		const beat = heartbeatIntervalMs(3_000);
		expect(beat).toBeLessThanOrEqual(3_000 / 4);
		expect(beat).toBeGreaterThan(0);
	});
	it("never beats faster than 250 ms", () => {
		expect(heartbeatIntervalMs(100)).toBe(250);
	});
});
