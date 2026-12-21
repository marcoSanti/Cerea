import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { collections, ready } from "#lib/server/database.ts";
import { ABORT_KEEP_MS, AbortedGenerations } from "#lib/server/abortedGenerations.ts";

beforeAll(async () => {
	await ready;
});

// An hour-long poll interval: the specs drive `poll()` themselves.
const made: AbortedGenerations[] = [];
async function make(now: () => number = Date.now) {
	const tracker = new AbortedGenerations({ pollMs: 3_600_000, now });
	made.push(tracker);
	await tracker.poll(); // joins the read the constructor starts
	return tracker;
}

describe("AbortedGenerations", { concurrent: false }, () => {
	afterEach(async () => {
		for (const tracker of made.splice(0)) tracker.stop();
		vi.restoreAllMocks();
		await collections.abortedGenerations.deleteMany({});
	});

	it("shows a stop noted by this process at once, with no database read", async () => {
		const tracker = await make();
		const find = vi.spyOn(collections.abortedGenerations, "find");
		const id = new ObjectId().toString();
		const at = new Date();
		tracker.noteAbort(id, at);
		expect(tracker.getAbortTime(id)).toEqual(at);
		expect(find).not.toHaveBeenCalled();
	});

	it("keeps the newest time when the same conversation is stopped again", async () => {
		const tracker = await make();
		const id = new ObjectId().toString();
		tracker.noteAbort(id, new Date(2000));
		tracker.noteAbort(id, new Date(1000));
		expect(tracker.getAbortTime(id)).toEqual(new Date(2000));
	});

	it("sees a stop written by another process on its next poll", async () => {
		const tracker = await make();
		await tracker.poll();
		const conversationId = new ObjectId();
		const at = new Date();
		// What another process's stop-generating route does.
		await collections.abortedGenerations.insertOne({
			_id: new ObjectId(),
			conversationId,
			createdAt: at,
			updatedAt: at,
		});
		expect(tracker.getAbortTime(conversationId.toString())).toBeUndefined();
		await tracker.poll();
		expect(tracker.getAbortTime(conversationId.toString())).toEqual(at);
	});

	it("asks only for rows written within the keep window", async () => {
		const clock = Date.now();
		const find = vi.spyOn(collections.abortedGenerations, "find");
		const tracker = await make(() => clock);
		await tracker.poll();
		const filter = find.mock.calls.at(-1)?.[0] as { $or: Array<{ updatedAt?: { $gte: Date } }> };
		expect(filter.$or[0].updatedAt?.$gte).toEqual(new Date(clock - ABORT_KEEP_MS));
	});

	async function insertAt(at: Date) {
		const conversationId = new ObjectId();
		await collections.abortedGenerations.insertOne({
			_id: new ObjectId(),
			conversationId,
			createdAt: at,
			updatedAt: at,
		});
		return conversationId.toString();
	}

	it("does not miss a row from a process whose clock runs behind", async () => {
		const tracker = await make();
		await insertAt(new Date());
		await tracker.poll();
		const behind = await insertAt(new Date(Date.now() - 30_000));
		await tracker.poll();
		expect(tracker.getAbortTime(behind)).toBeDefined();
	});

	it("does not miss later stops after a row from a process whose clock runs ahead", async () => {
		const tracker = await make();
		// An hour ahead: with a cursor this would have moved it into the future.
		const ahead = await insertAt(new Date(Date.now() + 3_600_000));
		await tracker.poll();
		expect(tracker.getAbortTime(ahead)).toBeDefined();
		const later = await insertAt(new Date());
		await tracker.poll();
		expect(tracker.getAbortTime(later)).toBeDefined();
	});

	it("sees a row again on every poll without changing what it holds", async () => {
		const tracker = await make();
		const id = await insertAt(new Date());
		await tracker.poll();
		const first = tracker.getAbortTime(id);
		await tracker.poll();
		expect(tracker.getAbortTime(id)).toEqual(first);
	});

	it("falls back to createdAt for a row with no updatedAt", async () => {
		const conversationId = new ObjectId();
		const created = new Date();
		await collections.abortedGenerations.insertOne({
			_id: new ObjectId(),
			conversationId,
			createdAt: created,
		} as never);
		const tracker = await make();
		await tracker.poll();
		expect(tracker.getAbortTime(conversationId.toString())).toEqual(created);
	});

	it("prunes entries older than the rows' own expiry", async () => {
		let clock = Date.now();
		const tracker = await make(() => clock);
		const id = await insertAt(new Date(clock));
		await tracker.poll();
		expect(tracker.getAbortTime(id)).toBeDefined();
		clock += ABORT_KEEP_MS + 1;
		await tracker.poll();
		expect(tracker.getAbortTime(id)).toBeUndefined();
	});

	it("drops a stop whose row was deleted after the next poll", async () => {
		const tracker = await make();
		const id = await insertAt(new Date());
		await tracker.poll();
		expect(tracker.getAbortTime(id)).toBeDefined();
		await collections.abortedGenerations.deleteMany({});
		await tracker.poll();
		expect(tracker.getAbortTime(id)).toBeUndefined();
	});

	it("keeps a noted stop through a poll that started before it, drops it after the next", async () => {
		const tracker = await make();
		let release: () => void = () => undefined;
		const gate = new Promise<void>((r) => (release = r));
		const find = collections.abortedGenerations.find.bind(collections.abortedGenerations);
		vi.spyOn(collections.abortedGenerations, "find").mockImplementationOnce(((...a: unknown[]) => {
			const cursor = (find as (...x: unknown[]) => { toArray: () => Promise<unknown[]> })(...a);
			return { toArray: async () => (await gate, cursor.toArray()) };
		}) as never);
		const running = tracker.poll(); // started, not finished
		const id = new ObjectId().toString();
		tracker.noteAbort(id, new Date()); // noted while that poll is under way
		release();
		await running;
		expect(tracker.getAbortTime(id)).toBeDefined(); // the poll may not have seen its row
		await tracker.poll(); // started after: the row is visible or was deleted
		expect(tracker.getAbortTime(id)).toBeUndefined();
	});

	it("keeps what it knew when a poll fails, and tries again", async () => {
		const tracker = await make();
		const id = new ObjectId().toString();
		tracker.noteAbort(id, new Date());
		vi.spyOn(collections.abortedGenerations, "find").mockImplementationOnce(() => {
			throw new Error("db down");
		});
		await tracker.poll();
		expect(tracker.getAbortTime(id)).toBeDefined();
		await expect(tracker.poll()).resolves.toBeUndefined();
	});

	it("does not run two polls at once", async () => {
		const tracker = await make();
		await tracker.poll();
		const find = vi.spyOn(collections.abortedGenerations, "find");
		await Promise.all([tracker.poll(), tracker.poll(), tracker.poll()]);
		expect(find).toHaveBeenCalledTimes(1);
	});
});
