import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { collections, ready } from "#lib/server/database.ts";
import {
	ABORT_CURSOR_MARGIN_MS,
	ABORT_KEEP_MS,
	AbortedGenerations,
} from "#lib/server/abortedGenerations.ts";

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

	it("reads the whole collection once, then only rows changed since the newest seen", async () => {
		const old = new Date(Date.now() - 20_000);
		const oldId = new ObjectId();
		await collections.abortedGenerations.insertOne({
			_id: new ObjectId(),
			conversationId: oldId,
			createdAt: old,
			updatedAt: old,
		});
		const find = vi.spyOn(collections.abortedGenerations, "find");
		const tracker = await make();
		expect(find).toHaveBeenLastCalledWith({});
		expect(tracker.getAbortTime(oldId.toString())).toEqual(old);

		await tracker.poll();
		const filter = find.mock.calls.at(-1)?.[0] as { updatedAt: { $gte: Date } };
		expect(filter.updatedAt.$gte).toEqual(new Date(old.getTime() - ABORT_CURSOR_MARGIN_MS));
	});

	it("does not miss a row from a process whose clock runs a few seconds behind", async () => {
		const tracker = await make();
		const newer = new Date();
		const first = new ObjectId();
		await collections.abortedGenerations.insertOne({
			_id: new ObjectId(),
			conversationId: first,
			createdAt: newer,
			updatedAt: newer,
		});
		await tracker.poll();
		const behind = new Date(newer.getTime() - 3_000);
		const second = new ObjectId();
		await collections.abortedGenerations.insertOne({
			_id: new ObjectId(),
			conversationId: second,
			createdAt: behind,
			updatedAt: behind,
		});
		await tracker.poll();
		expect(tracker.getAbortTime(second.toString())).toEqual(behind);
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
		const id = new ObjectId().toString();
		tracker.noteAbort(id, new Date(clock));
		await tracker.poll();
		expect(tracker.getAbortTime(id)).toBeDefined();
		clock += ABORT_KEEP_MS + 1;
		await tracker.poll();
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
