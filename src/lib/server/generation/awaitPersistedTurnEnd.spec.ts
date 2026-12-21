import { describe, expect, it } from "vitest";
import { awaitPersistedTurnEnd } from "./awaitPersistedTurnEnd";
import { MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import type { Message } from "#lib/types/Message.ts";

const message = (state?: "running" | "done" | "failed"): Message =>
	({
		id: "m1",
		from: "assistant",
		content: state === "done" ? "the answer" : "",
		updates: state ? [{ type: MessageUpdateType.TurnState, state, serverNow: 0 }] : [],
	}) as unknown as Message;

/** A clock the fake sleep advances, so no test waits for real time. */
function clock() {
	let t = 1_000_000;
	return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

describe("awaitPersistedTurnEnd", () => {
	it("waits until the message carries the end the state document already has", async () => {
		const { now, sleep } = clock();
		const copies = [message("running"), message("running"), message("done")];
		let reads = 0;
		const ok = await awaitPersistedTurnEnd({
			status: "done",
			endedAt: new Date(now()),
			load: async () => copies[Math.min(reads++, copies.length - 1)],
			now,
			sleep,
		});
		expect(ok).toBe(true);
		expect(reads).toBe(3);
	});

	it("gives up after the bound when the save never lands", async () => {
		const { now, sleep } = clock();
		const ok = await awaitPersistedTurnEnd({
			status: "done",
			endedAt: new Date(now()),
			load: async () => message("running"),
			now,
			sleep,
			maxMs: 500,
		});
		expect(ok).toBe(false);
	});

	it("does not wait for a turn that is still running, or one that ended long ago", async () => {
		const { now, sleep } = clock();
		let reads = 0;
		const load = async () => (reads++, message("running"));
		expect(await awaitPersistedTurnEnd({ status: "running", load, now, sleep })).toBe(true);
		expect(
			await awaitPersistedTurnEnd({
				status: "done",
				endedAt: new Date(now() - 60_000),
				load,
				now,
				sleep,
			})
		).toBe(true);
		expect(reads).toBe(0);
	});

	it("returns at once when the message already says so", async () => {
		const { now, sleep } = clock();
		let reads = 0;
		const ok = await awaitPersistedTurnEnd({
			status: "failed",
			endedAt: new Date(now()),
			load: async () => (reads++, message("failed")),
			now,
			sleep,
		});
		expect(ok).toBe(true);
		expect(reads).toBe(1);
	});
});
