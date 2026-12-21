/**
 * The one lease primitive over Mongo (ADR 0153).
 *
 * A lease is a few fields on a row: who holds it, and until when. Every durable runner and lock
 * in Cerea keeps those fields under its own names, and rows already on disk keep them, so a lease
 * here is described by `LeaseFields` (dotted paths, so it can sit inside a sub-document) rather
 * than imposed on the row. What the primitive adds is the one correct way to ask the questions:
 *
 * - `free` / `expired` / `live`: filters, so "may I take it" is decided by the same write that
 *   takes it (`findOneAndUpdate`, or `acquireKey` for a lock with no row of its own).
 * - `take`: the update that takes it, and bumps the fencing token when the row has one.
 * - `renew`, `release`, `stillMine`: only the holder's id matches, so a holder that lost the lease
 *   (it ran out and another took it) renews nothing and releases nothing.
 *
 * Two clocks are in use on disk. `until` is an expiry date (the lease is free once it passes);
 * `beat` is the time of the last heartbeat, with the allowed silence (`ttlMs`) given by the
 * caller. Only Mongo 4.4 operators are used.
 *
 * **Fencing.** `token` counts the takes of the lease, monotonic while its row exists. A holder
 * that must be sure it still holds the lease (not just that someone with its id does) keeps the
 * token its take returned and asks `stillMine(…, token)`.
 */

import type { Collection, Document, Filter } from "mongodb";

export interface LeaseFields {
	/** Expiry date: free when null, absent or not after now. */
	until?: string;
	/** Last heartbeat: free when null, absent or older than `ttlMs`. Use `until` or `beat`. */
	beat?: string;
	/** The holder's id. Without it, nothing checks who is renewing or releasing. */
	owner?: string;
	/** The fencing counter, bumped by every take. */
	token?: string;
	/**
	 * `release` removes the fields instead of setting them to null; a path removes that (the
	 * sub-document the lease sits in) in place of the fields.
	 */
	unset?: boolean | string;
}

const clock = (f: LeaseFields) => (f.until ?? f.beat) as string;
const lapsed = (f: LeaseFields, now: Date, ttlMs: number) =>
	f.until ? { $lte: now } : { $lt: new Date(now.getTime() - ttlMs) };

/**
 * The update that gives the lease back, with the caller's own `set` merged in: the lease's fields
 * go to null, or are removed when the row keeps no empty fields (`unset`).
 */
export function clear(f: LeaseFields, set: Document = {}, inc: Document = {}): Document {
	const fields = [clock(f), ...(f.owner ? [f.owner] : [])];
	const all = f.unset ? set : { ...Object.fromEntries(fields.map((k) => [k, null])), ...set };
	return {
		...(Object.keys(all).length ? { $set: all } : {}),
		...(Object.keys(inc).length ? { $inc: inc } : {}),
		...(f.unset
			? {
					$unset: Object.fromEntries(
						(typeof f.unset === "string" ? [f.unset] : fields).map((k) => [k, ""])
					),
				}
			: {}),
	};
}

/** Filter: the lease is past its time. A row that never had one does not match (see `free`). */
export function expired(f: LeaseFields, now: Date, ttlMs = 0): Document {
	return { [clock(f)]: lapsed(f, now, ttlMs) };
}

/** Filter: no one holds the lease (never taken, released, or run out). */
export function free(f: LeaseFields, now: Date, ttlMs = 0): Document {
	return { $or: [{ [clock(f)]: null }, expired(f, now, ttlMs)] };
}

/** Filter: `owner` holds a lease that has not run out. */
export function live(f: LeaseFields, owner: string | undefined, now: Date, ttlMs = 0): Document {
	return {
		...(f.owner && owner !== undefined ? { [f.owner]: owner } : {}),
		[clock(f)]: f.until ? { $gt: now } : { $gte: new Date(now.getTime() - ttlMs) },
	};
}

/** The fields a take or a renewal writes: the new time, and for a take the owner. */
function stamp(f: LeaseFields, now: Date, ttlMs: number): Document {
	return { [clock(f)]: f.until ? new Date(now.getTime() + ttlMs) : now };
}

/**
 * The update that takes the lease, with the caller's own `set` and `inc` merged in. Operators
 * with nothing in them are left out: Mongo 4.4 rejects an empty `$inc` or `$setOnInsert`.
 */
export function take(
	f: LeaseFields,
	owner: string | undefined,
	now: Date,
	ttlMs: number,
	extra: { set?: Document; inc?: Document; unset?: string[] } = {}
): Document {
	const set = {
		...stamp(f, now, ttlMs),
		...(f.owner && owner !== undefined ? { [f.owner]: owner } : {}),
		...extra.set,
	};
	const inc = { ...(f.token ? { [f.token]: 1 } : {}), ...extra.inc };
	return {
		$set: set,
		...(Object.keys(inc).length ? { $inc: inc } : {}),
		...(extra.unset?.length ? { $unset: Object.fromEntries(extra.unset.map((k) => [k, ""])) } : {}),
	};
}

/** Push the lease on. False when `owner` no longer holds it on a row matching `filter`. */
export async function renew<T extends Document>(
	coll: Collection<T>,
	f: LeaseFields,
	filter: Filter<T>,
	owner: string | undefined,
	ttlMs: number,
	extra: Document = {}
): Promise<boolean> {
	const mine = f.owner && owner !== undefined ? { [f.owner]: owner } : {};
	const res = await coll.updateOne(
		{ ...filter, ...mine } as Filter<T>,
		{
			$set: { ...stamp(f, new Date(), ttlMs), ...extra },
		} as Document
	);
	return res.matchedCount > 0;
}

/** Give the lease back. Matches only a row `owner` holds, so a late release frees nothing. */
export async function release<T extends Document>(
	coll: Collection<T>,
	f: LeaseFields,
	filter: Filter<T>,
	owner: string | undefined,
	set: Document = {},
	inc: Document = {}
): Promise<boolean> {
	const mine = f.owner && owner !== undefined ? { [f.owner]: owner } : {};
	const res = await coll.updateOne({ ...filter, ...mine } as Filter<T>, clear(f, set, inc));
	return res.matchedCount > 0;
}

/** Whether `owner` (and, when given, this fencing token) still holds a lease that has not run out. */
export async function stillMine<T extends Document>(
	coll: Collection<T>,
	f: LeaseFields,
	filter: Filter<T>,
	owner: string | undefined,
	ttlMs = 0,
	token?: number
): Promise<boolean> {
	const n = await coll.countDocuments({
		...filter,
		...live(f, owner, new Date(), ttlMs),
		...(f.token && token !== undefined ? { [f.token]: token } : {}),
	} as Filter<T>);
	return n > 0;
}

/**
 * Take a lease kept on a row of its own, named by `key` (a unique index on `key` is needed). The
 * row is made on the first take and taken over once it has run out, in one atomic upsert: of any
 * number of contenders exactly one gets the token, the others get null.
 */
export async function acquireKey<T extends Document>(
	coll: Collection<T>,
	f: Required<Pick<LeaseFields, "until" | "owner" | "token">>,
	key: string,
	owner: string,
	ttlMs: number,
	extra: { set?: Document; onInsert?: Document } = {}
): Promise<{ token: number } | null> {
	const now = new Date();
	const update = take(f, owner, now, ttlMs, { set: extra.set });
	try {
		const row = await coll.findOneAndUpdate(
			{ key, ...free(f, now) } as unknown as Filter<T>,
			{ ...update, ...(extra.onInsert ? { $setOnInsert: extra.onInsert } : {}) } as Document,
			{ upsert: true, returnDocument: "after" }
		);
		const token = (row as Document | null)?.[f.token] as number | undefined;
		return token === undefined ? null : { token };
	} catch (err) {
		// The row exists and is held: the upsert tried to make a second one.
		if ((err as { code?: number }).code === 11000) return null;
		throw err;
	}
}
