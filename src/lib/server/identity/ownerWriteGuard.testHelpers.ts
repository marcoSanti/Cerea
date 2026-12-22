/**
 * A driver-level check for specs (ADR 0161): wraps the write methods of the MongoDB driver's
 * `Collection` and records every write that stores, in an owner field of `PERSON_KEY_PLAN`, the
 * account id of a user who has a gateway id. With the re-key on, such a write should store the
 * person key: the type checker cannot say so, because an `OwnerKey` takes both.
 *
 * Writes whose nearest caller is a spec or a test helper are left out: specs seed rows under the old
 * key on purpose. It imports no application module, so that installing it changes no mock.
 */
import { Collection, ObjectId, type Document } from "mongodb";

import { PERSON_KEY_PLAN } from "./personKeyPlan.ts";

const METHODS = [
	"insertOne",
	"insertMany",
	"updateOne",
	"updateMany",
	"findOneAndUpdate",
	"replaceOne",
	"findOneAndReplace",
	"bulkWrite",
] as const;

/** collection name -> owner field paths. */
const PLANNED = new Map<string, Set<string>>();
for (const entry of Object.values(PERSON_KEY_PLAN)) {
	if (!Array.isArray(entry)) continue;
	for (const t of entry) {
		if (t.blob || t.cas) continue;
		PLANNED.set(t.collection, (PLANNED.get(t.collection) ?? new Set()).add(t.field));
	}
}
/** The stored files' owner fields, in any GridFS `<bucket>.files`. */
const FILE_FIELDS = ["metadata.owner", "metadata.cas.owner"];

/** The value a document or a `$set` gives a dot path, whether it nests it or names it whole. */
function valueAt(doc: unknown, path: string): unknown {
	if (!doc || typeof doc !== "object") return undefined;
	const record = doc as Record<string, unknown>;
	if (path in record) return record[path];
	const parts = path.split(".");
	for (let i = parts.length - 1; i > 0; i--) {
		const head = parts.slice(0, i).join(".");
		if (head in record) return valueAt(record[head], parts.slice(i).join("."));
	}
	return undefined;
}

type Write = { field: string; value: unknown };

function fromUpdate(filter: unknown, update: unknown, upsert: boolean, field: string): Write[] {
	const stages = Array.isArray(update) ? update : [update];
	const out: Write[] = [];
	let set = false;
	for (const stage of stages as Document[]) {
		for (const op of ["$set", "$setOnInsert", "$addFields"]) {
			const value = valueAt(stage?.[op], field);
			if (value === undefined) continue;
			set = true;
			out.push({ field, value });
		}
	}
	// A row an upsert creates takes the filter's equality fields.
	if (!set && upsert) out.push({ field, value: valueAt(filter, field) });
	return out;
}

function writesOf(method: string, args: unknown[], field: string): Write[] {
	const [first, second, third] = args as [Document, Document, Document | undefined];
	const upsert = Boolean(third?.upsert);
	switch (method) {
		case "insertOne":
			return [{ field, value: valueAt(first, field) }];
		case "insertMany":
			return (first as unknown as Document[]).map((d) => ({ field, value: valueAt(d, field) }));
		case "replaceOne":
		case "findOneAndReplace":
			return [{ field, value: valueAt(second, field) }];
		case "bulkWrite":
			return (first as unknown as Document[]).flatMap((op) => {
				if (op.insertOne) return writesOf("insertOne", [op.insertOne.document], field);
				const u = op.updateOne ?? op.updateMany;
				if (u) return fromUpdate(u.filter, u.update, Boolean(u.upsert), field);
				return op.replaceOne
					? writesOf("replaceOne", [undefined, op.replaceOne.replacement], field)
					: [];
			});
		default:
			return fromUpdate(first, second, upsert, field);
	}
}

/** The nearest application or spec file on the stack, or undefined for a driver-internal write. */
function caller(): string | undefined {
	const limit = Error.stackTraceLimit;
	Error.stackTraceLimit = 60;
	const stack = new Error().stack ?? "";
	Error.stackTraceLimit = limit;
	return stack
		.split("\n")
		.find((l) => /\/(src|scripts)\//.test(l) && !/node_modules|ownerWriteGuard/.test(l))
		?.replace(/^.*?((?:src|scripts)\/[^)]*?):(\d+):\d+\)?$/, "$1:$2");
}

const SEEDING = /\.(spec|test|testHelpers|indexes)\.ts|__tests__|testHelpers/;

export interface OwnerWriteGuard {
	/** `<collection>.<field> written by <file:line>`, once each. */
	violations: Set<string>;
	/** The `<collection>.<field>` pairs application code wrote an owner into, violation or not. */
	seen: Set<string>;
	restore(): void;
}

export function installOwnerWriteGuard(
	options: {
		/** Writes are only looked at while this says so (a spec may switch the re-key off). */
		active?: () => boolean;
		/** Given each document a spec or helper inserts, before it is written. */
		onSeed?: (name: string, docs: Document[], db: import("mongodb").Db) => Promise<void>;
		/** Given each filter a spec or helper reads, updates or deletes by; returns the one to use. */
		onSpecFilter?: (name: string, fields: ReadonlySet<string>, filter: unknown) => unknown;
		/** Which of the two keys a row takes when a spec upserts by a filter that was widened to both. */
		upsertTakes?: "userId" | "personKey";
	} = {}
): OwnerWriteGuard {
	const violations = new Set<string>();
	const seen = new Set<string>();
	const proto = Collection.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
	const originals = new Map<string, (...a: unknown[]) => unknown>();

	const FILTERED = [
		"find",
		"findOne",
		"countDocuments",
		"deleteOne",
		"deleteMany",
		"updateOne",
		"updateMany",
		"findOneAndUpdate",
		"findOneAndDelete",
	];
	const specFilters = (method: string) => {
		const original = proto[method];
		if (!originals.has(method)) originals.set(method, original);
		proto[method] = function (this: Collection, ...args: unknown[]) {
			const fields = PLANNED.get(this.collectionName);
			if (fields && args[0] && (!options.active || options.active())) {
				const from = caller();
				if (from && SEEDING.test(from)) {
					const before = args[0] as Document;
					const after = options.onSpecFilter?.(this.collectionName, fields, before) as Document;
					args[0] = after;
					// An upsert whose filter is a `$in` does not give the new row its owner.
					if ((args[2] as { upsert?: boolean } | undefined)?.upsert && after) {
						const owners: Document = {};
						for (const field of fields) {
							if (before[field] === after[field]) continue;
							const [id, key] = (after[field] as { $in: unknown[] }).$in;
							owners[field] = options.upsertTakes === "personKey" ? key : id;
						}
						const update = args[1] as Document;
						args[1] = { ...update, $setOnInsert: { ...update.$setOnInsert, ...owners } };
					}
				}
			}
			return original.apply(this, args);
		};
	};

	for (const method of METHODS) {
		const original = proto[method];
		originals.set(method, original);
		proto[method] = function (this: Collection, ...args: unknown[]) {
			const name = this.collectionName;
			const fields = name.endsWith(".files") ? FILE_FIELDS : PLANNED.get(name);
			if (options.active && !options.active()) return original.apply(this, args);
			const inserting = method === "insertOne" || method === "insertMany";
			const seeds = options.onSeed && inserting && (fields || name === "users");
			const from = fields || seeds ? caller() : undefined;
			const db = (this as unknown as { s: { db: import("mongodb").Db } }).s.db;
			if (from && SEEDING.test(from)) {
				if (!seeds) return original.apply(this, args);
				const docs = (method === "insertOne" ? [args[0]] : args[0]) as Document[];
				return (async () => {
					await options.onSeed?.(name, docs, db);
					return original.apply(this, args);
				})();
			}
			if (!fields) return original.apply(this, args);
			// Read now: the driver adds `_id` to what it inserts, and callers reuse their objects.
			const writes = [...fields].flatMap((field) => writesOf(method, args, field));
			return (async () => {
				const result = await original.apply(this, args);
				for (const { field, value } of writes) {
					if (value === undefined || value === null) continue;
					seen.add(`${name}.${field}`);
					const hex = typeof value === "string" && /^[0-9a-f]{24}$/.test(value);
					// A person key is a string. `_id` of a user who has one is what must not be stored.
					const id = value instanceof ObjectId ? value : hex ? new ObjectId(value) : null;
					if (!id) continue;
					const mapped = await db
						.collection("users")
						.countDocuments({ _id: id, gatewayUserId: { $type: "string" } });
					if (mapped) violations.add(`${name}.${field} written by ${from ?? "the driver"}`);
				}
				return result;
			})();
		};
	}

	if (options.onSpecFilter) FILTERED.forEach(specFilters);

	return {
		violations,
		seen,
		restore() {
			for (const [method, original] of originals) proto[method] = original;
		},
	};
}
