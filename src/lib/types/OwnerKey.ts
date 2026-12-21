import type { ObjectId } from "mongodb";

/**
 * A person's key in a per-user row (ADR 0161): the gateway user id, or the hex of Cerea's own
 * `users._id` on an install with no gateway. A string.
 */
export type PersonId = string;

/**
 * What a per-user row's owner field may hold while the re-key can run: the `ObjectId` it was
 * written with (and still is, while `PERSON_KEY_MIGRATION_ENABLED` is false), or the person key.
 * Mongo matches either in one `$in`.
 */
export type OwnerKey = ObjectId | PersonId;
