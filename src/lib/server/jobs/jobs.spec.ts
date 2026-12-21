/* eslint-disable @typescript-eslint/no-non-null-assertion -- rows the test just wrote are there */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId, type Collection } from "mongodb";
import { Database, ready } from "#lib/server/database.ts";
import { claim, every, giveUp, keepAlive, lease, type JobFields } from "./index";

await ready;

// A scratch collection in the test database: the primitive works on any row, whatever it is named.
type Row = {
	_id: ObjectId;
	key?: string;
	state: string;
	dueAt?: Date;
	attempts?: number;
	leaseUntil?: Date | null;
	leaseOwner?: string | null;
	beatAt?: Date | null;
	nested?: { until?: Date; holder?: string };
	token?: number;
};
const coll = (await Database.getInstance()).rawCollection(
	"jobs_spec"
) as unknown as Collection<Row>;
const until: JobFields = {
	until: "leaseUntil",
	owner: "leaseOwner",
	attempts: "attempts",
	token: "token",
};
const MIN = 60_000;

beforeAll(async () => {
	await coll.createIndex({ key: 1 }, { unique: true, sparse: true });
});
afterEach(async () => {
	await coll.deleteMany({});
	vi.useRealTimers();
});

const row = (over: Partial<Row> = {}): Row => ({ _id: new ObjectId(), state: "queued", ...over });
const due = (now: Date) => ({
	$or: [
		{ state: "queued", dueAt: { $lte: now } },
		{ state: "running", ...lease.expired(until, now) },
	],
});

describe("claim", () => {
	it("takes a due row once when two contenders race, and counts the attempt", async () => {
		await coll.insertOne(row({ dueAt: new Date(Date.now() - 1000) }));
		const now = new Date();
		const [a, b] = await Promise.all(
			["a", "b"].map((owner) =>
				claim(coll, until, { filter: due(now), owner, ttlMs: MIN, now, set: { state: "running" } })
			)
		);
		expect([a, b].filter(Boolean)).toHaveLength(1);
		const won = (a ?? b)!;
		expect(won).toMatchObject({ state: "running", attempts: 1, token: 1 });
		expect(won.leaseUntil!.getTime()).toBe(now.getTime() + MIN);
	});

	it("leaves a row whose lease still holds, and takes it over once it has run out", async () => {
		const held = row({ state: "running", leaseOwner: "a", leaseUntil: new Date(Date.now() + MIN) });
		await coll.insertOne(held);
		const now = () => new Date();
		const take = (owner: string) =>
			claim(coll, until, { filter: due(now()), owner, ttlMs: MIN, set: { state: "running" } });
		expect(await take("b")).toBeNull();
		await coll.updateOne({ _id: held._id }, { $set: { leaseUntil: new Date(Date.now() - 1) } });
		const taken = await take("b");
		expect(taken).toMatchObject({ leaseOwner: "b", attempts: 1, token: 1 });
	});

	it("returns the row as it was when asked, and sorts", async () => {
		await coll.insertMany([
			row({ dueAt: new Date(2000) }),
			row({ dueAt: new Date(1000), attempts: 4 }),
		]);
		const before = await claim(coll, until, {
			filter: due(new Date()),
			owner: "a",
			ttlMs: MIN,
			sort: { dueAt: 1 },
			set: { state: "running" },
			returnDocument: "before",
		});
		expect(before).toMatchObject({ state: "queued", attempts: 4 });
	});
});

describe("the fencing token", () => {
	it("grows with every take, so a holder that lost the lease can tell", async () => {
		const r = row({ state: "running" });
		await coll.insertOne(r);
		const take = async (owner: string) =>
			(await claim(coll, until, {
				filter: { _id: r._id, ...lease.free(until, new Date()) },
				owner,
				ttlMs: MIN,
			}))!;
		const first = await take("a");
		await coll.updateOne({ _id: r._id }, { $set: { leaseUntil: new Date(Date.now() - 1) } });
		const second = await take("b");
		expect([first.token, second.token]).toEqual([1, 2]);
		// "a" lost it: neither a renewal nor the token check says it is still its own.
		expect(await lease.renew(coll, until, { _id: r._id }, "a", MIN)).toBe(false);
		expect(await lease.stillMine(coll, until, { _id: r._id }, "a", 0, first.token)).toBe(false);
		expect(await lease.stillMine(coll, until, { _id: r._id }, "b", 0, second.token)).toBe(true);
		// The same id after losing and retaking is told apart by the token.
		await coll.updateOne({ _id: r._id }, { $set: { leaseUntil: new Date(Date.now() - 1) } });
		await take("a");
		expect(await lease.stillMine(coll, until, { _id: r._id }, "a", 0, first.token)).toBe(false);
	});
});

describe("renew, release and stillMine", () => {
	it("only the holder renews or releases; a late release frees nothing", async () => {
		const r = row({ state: "running", leaseOwner: "a", leaseUntil: new Date(Date.now() + 1000) });
		await coll.insertOne(r);
		expect(await lease.renew(coll, until, { _id: r._id }, "b", MIN)).toBe(false);
		expect(await lease.release(coll, until, { _id: r._id }, "b")).toBe(false);
		expect(await lease.renew(coll, until, { _id: r._id }, "a", MIN)).toBe(true);
		expect((await coll.findOne({ _id: r._id }))!.leaseUntil!.getTime()).toBeGreaterThan(
			Date.now() + 30_000
		);
		expect(await lease.stillMine(coll, until, { _id: r._id }, "a")).toBe(true);
		expect(await lease.release(coll, until, { _id: r._id }, "a", { state: "done" })).toBe(true);
		expect(await coll.findOne({ _id: r._id })).toMatchObject({
			state: "done",
			leaseOwner: null,
			leaseUntil: null,
		});
		expect(await lease.stillMine(coll, until, { _id: r._id }, "a")).toBe(false);
	});

	it("works on a lease nested in a sub-document, released by removing the sub-document", async () => {
		const f: lease.LeaseFields = { until: "nested.until", owner: "nested.holder", unset: "nested" };
		const r = row({});
		await coll.insertOne(r);
		const now = new Date();
		const free = { _id: r._id, ...lease.free(f, now) };
		const [a, b] = await Promise.all(
			["a", "b"].map((o) => coll.updateOne(free, lease.take(f, o, now, MIN)))
		);
		expect(a.modifiedCount + b.modifiedCount).toBe(1);
		const holder = (await coll.findOne({ _id: r._id }))!.nested!.holder!;
		expect(await lease.release(coll, f, { _id: r._id }, "nobody")).toBe(false);
		expect(await lease.release(coll, f, { _id: r._id }, holder)).toBe(true);
		expect(await coll.findOne({ _id: r._id })).not.toHaveProperty("nested");
	});

	it("a lease kept as a last-beat time is free once the silence outlasts the ttl", async () => {
		const f: lease.LeaseFields = { beat: "beatAt" };
		const fresh = row({ state: "running", beatAt: new Date() });
		const stale = row({ state: "running", beatAt: new Date(Date.now() - 10 * MIN) });
		await coll.insertMany([fresh, stale]);
		const found = await coll.find(lease.free(f, new Date(), 2 * MIN)).toArray();
		expect(found.map((r) => r._id)).toEqual([stale._id]);
		expect(await lease.stillMine(coll, f, { _id: fresh._id }, undefined, 2 * MIN)).toBe(true);
		expect(await lease.stillMine(coll, f, { _id: stale._id }, undefined, 2 * MIN)).toBe(false);
	});
});

describe("acquireKey", () => {
	const f = { until: "leaseUntil", owner: "leaseOwner", token: "token" } as const;

	it("gives one of many contenders the lock, and the next one after expiry with a higher token", async () => {
		const results = await Promise.all(
			Array.from({ length: 50 }, (_, i) => lease.acquireKey(coll, f, "k", `o${i}`, MIN))
		);
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await coll.countDocuments({ key: "k" })).toBe(1);
		expect(await lease.acquireKey(coll, f, "k", "late", MIN)).toBeNull();
		await coll.updateOne({ key: "k" }, { $set: { leaseUntil: new Date(Date.now() - 1) } });
		expect(await lease.acquireKey(coll, f, "k", "late", MIN)).toEqual({ token: 2 });
		expect(await coll.countDocuments({ key: "k" })).toBe(1);
	});

	it("keeps other keys apart, and sets extra fields on make and on take", async () => {
		const a = await lease.acquireKey(coll, f, "a", "x", MIN, { onInsert: { state: "made" } });
		const b = await lease.acquireKey(coll, f, "b", "x", MIN, { set: { state: "taken" } });
		expect([a, b]).toEqual([{ token: 1 }, { token: 1 }]);
		expect((await coll.findOne({ key: "a" }))!.state).toBe("made");
		expect((await coll.findOne({ key: "b" }))!.state).toBe("taken");
	});
});

describe("giveUp", () => {
	it("sends rows whose lease ran out with no attempts left to the dead state", async () => {
		const gone = { state: "running", leaseOwner: "x", leaseUntil: new Date(Date.now() - 1) };
		const dead = row({ ...gone, attempts: 3 });
		const retry = row({ ...gone, attempts: 2 });
		const live = row({ ...gone, leaseUntil: new Date(Date.now() + MIN), attempts: 3 });
		await coll.insertMany([dead, retry, live]);
		const n = await giveUp(coll, until, {
			filter: { state: "running" },
			maxAttempts: 3,
			ttlMs: MIN,
			now: new Date(),
			set: { state: "dead" },
		});
		expect(n).toBe(1);
		expect(await coll.findOne({ _id: dead._id })).toMatchObject({
			state: "dead",
			leaseOwner: null,
			leaseUntil: null,
		});
		expect((await coll.findOne({ _id: retry._id }))!.state).toBe("running");
		expect((await coll.findOne({ _id: live._id }))!.state).toBe("running");
	});
});

describe("keepAlive and every", () => {
	it("beats until the lease is lost, then says so once and stops", async () => {
		vi.useFakeTimers();
		let held = true;
		const beat = vi.fn(async () => held);
		const onLost = vi.fn();
		const stop = keepAlive(100, beat, { onLost });
		await vi.advanceTimersByTimeAsync(350);
		expect(beat).toHaveBeenCalledTimes(3);
		held = false;
		await vi.advanceTimersByTimeAsync(1000);
		expect(beat).toHaveBeenCalledTimes(4);
		expect(onLost).toHaveBeenCalledTimes(1);
		stop();
	});

	it("a beat that throws is reported and tried again", async () => {
		vi.useFakeTimers();
		const onError = vi.fn();
		const beat = vi.fn().mockRejectedValueOnce(new Error("db away")).mockResolvedValue(true);
		const stop = keepAlive(100, beat, { onError });
		await vi.advanceTimersByTimeAsync(250);
		expect(onError).toHaveBeenCalledTimes(1);
		expect(beat).toHaveBeenCalledTimes(2);
		stop();
	});

	it("starts no pass once stopped, and a failing pass does not end the loop", async () => {
		vi.useFakeTimers();
		const pass = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(undefined);
		const stop = every(100, pass, "test pass failed");
		await vi.advanceTimersByTimeAsync(250);
		expect(pass).toHaveBeenCalledTimes(2);
		stop();
		await vi.advanceTimersByTimeAsync(1000);
		expect(pass).toHaveBeenCalledTimes(2);
	});
});
