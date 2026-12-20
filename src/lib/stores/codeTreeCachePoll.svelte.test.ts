import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("#lib/codeApi.ts", async () => {
	const actual = await vi.importActual<typeof import("#lib/codeApi.ts")>("#lib/codeApi.ts");
	return {
		...actual,
		listWorkspaces: vi.fn(async () => ({ workspaces: [] })),
		listAgents: vi.fn(async () => ({ agents: [] })),
	};
});

import { listAgents } from "#lib/codeApi.ts";
import { loadDeviceTree, useCodeTreePoll } from "./codeTreeCache.svelte";

let hidden = false;
function setHidden(value: boolean) {
	hidden = value;
	document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
	vi.useFakeTimers();
	hidden = false;
	Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
	vi.mocked(listAgents).mockClear();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("the shared session-list poll", () => {
	it("makes one request per interval however many consumers are mounted", async () => {
		const stops = [1, 2, 3, 4].map(() => useCodeTreePoll(() => ["dev"]));
		await vi.advanceTimersByTimeAsync(8_000);
		expect(listAgents).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(8_000);
		expect(listAgents).toHaveBeenCalledTimes(2);
		stops.forEach((s) => s());
	});

	it("asks only for the machines a consumer wants, once each", async () => {
		const stopA = useCodeTreePoll(() => ["a", "b"]);
		const stopB = useCodeTreePoll(() => ["b"]);
		const stopC = useCodeTreePoll(() => []);
		await vi.advanceTimersByTimeAsync(8_000);
		expect(
			vi
				.mocked(listAgents)
				.mock.calls.map((c) => c[0])
				.sort()
		).toEqual(["a", "b"]);
		stopA();
		stopB();
		stopC();
	});

	it("asks nothing while the tab is hidden", async () => {
		const stop = useCodeTreePoll(() => ["dev"]);
		setHidden(true);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(listAgents).not.toHaveBeenCalled();
		stop();
		setHidden(false);
	});

	it("stops with the last consumer", async () => {
		const stopA = useCodeTreePoll(() => ["dev"]);
		const stopB = useCodeTreePoll(() => ["dev"]);
		stopA();
		await vi.advanceTimersByTimeAsync(8_000);
		expect(listAgents).toHaveBeenCalledTimes(1);
		stopB();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(listAgents).toHaveBeenCalledTimes(1);
	});

	it("folds concurrent reads of one machine into one request; a forced read starts its own", async () => {
		await Promise.all([loadDeviceTree("x"), loadDeviceTree("x"), loadDeviceTree("x")]);
		expect(listAgents).toHaveBeenCalledTimes(1);
		await Promise.all([loadDeviceTree("x"), loadDeviceTree("x", { force: true })]);
		expect(listAgents).toHaveBeenCalledTimes(3);
	});
});
