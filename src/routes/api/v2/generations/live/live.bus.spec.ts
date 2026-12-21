import { afterEach, describe, expect, it, vi } from "vitest";

const cursor = (rows: unknown[]) => ({ toArray: async () => rows });
const running = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("#lib/server/database.ts", () => ({
	collections: {
		generations: { find: vi.fn(() => cursor(running.rows)), findOne: vi.fn(async () => null) },
		turnStates: { find: vi.fn(() => cursor([])) },
		conversations: { find: vi.fn(() => cursor([])) },
	},
}));
vi.mock("#lib/server/auth.ts", () => ({ authCondition: () => ({}) }));
vi.mock("#lib/server/logger.ts", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { GET } from "./+server.ts";
import { collections } from "#lib/server/database.ts";
import { Bus, setBusForTests } from "#lib/server/bus/index.ts";
import { LIVE_CHANNEL } from "#lib/server/bus/channels.ts";
import { FakeHub, FakeTransport } from "#lib/server/bus/fakeTransport.ts";

let ac = new AbortController();

async function open(): Promise<void> {
	const request = new Request("http://x/api/v2/generations/live", { signal: ac.signal });
	const res = (await GET({ locals: {}, request, url: new URL(request.url) } as never)) as Response;
	void res.text();
	await vi.advanceTimersByTimeAsync(0);
}

const sweeps = () => vi.mocked(collections.generations.find).mock.calls.length;

describe("liveness feed: doorbell and safety poll", () => {
	afterEach(() => {
		ac.abort();
		ac = new AbortController();
		vi.useRealTimers();
		setBusForTests(undefined);
		vi.mocked(collections.generations.find).mockClear();
		running.rows = [];
	});

	it("without Valkey sweeps every 2 s, as before", async () => {
		vi.useFakeTimers();
		running.rows = [{ generationId: "g", conversationId: { toString: () => "c" } }];
		setBusForTests(new Bus(null));
		await open();
		expect(sweeps()).toBe(1);
		await vi.advanceTimersByTimeAsync(1_999);
		expect(sweeps()).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(sweeps()).toBe(2);
	});

	it("with Valkey sweeps on a doorbell, and every 10 s otherwise", async () => {
		vi.useFakeTimers();
		running.rows = [{ generationId: "g", conversationId: { toString: () => "c" } }];
		const hub = new FakeHub();
		const mine = new FakeTransport(hub);
		const theirs = new FakeTransport(hub);
		setBusForTests(new Bus(mine));
		const other = new Bus(theirs);
		mine.setUp(true);
		theirs.setUp(true);
		await open();
		expect(sweeps()).toBe(1);
		await vi.advanceTimersByTimeAsync(9_000);
		expect(sweeps()).toBe(1);
		other.publish(LIVE_CHANNEL);
		await vi.advanceTimersByTimeAsync(0);
		expect(sweeps()).toBe(2);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(sweeps()).toBe(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(sweeps()).toBe(3);
	});
});
