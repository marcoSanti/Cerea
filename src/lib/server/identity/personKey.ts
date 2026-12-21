/**
 * The person key (ADR 0161): what a per-user row's owner field holds once the re-key has run.
 *
 * - On a gateway preset (`isGatewayPreset()`) it is the Pystino user id, a string.
 * - Without a gateway there is no person id, so it is Cerea's own `users._id`. Nothing is re-keyed
 *   there: the migration records "done" and stops (see `rekeyPersonKey.ts`).
 *
 * The key is read from the user record (`gatewayUserId` if set, else the hex `_id`), not from the
 * current mode. Switching an install from generic to gateway is not yet handled: rows already
 * keyed on the hex `_id` are not re-keyed when the gateway id arrives (ADR 0161 follow-up).
 *
 * **The window.** From the first boot that carries the re-key until its progress record says
 * "done", rows of one person may sit under either key, and a user the migration could not map yet
 * (`personKeyPending`) keeps its old key until its next gateway login. During that time a read
 * matches either key (`ownerKeys`), and a write matches either key and sets the new one
 * (`windowedFilter`, `windowedSet`), so a write re-keys the row it touches rather than creating a
 * second one beside it.
 *
 * **`PERSON_KEY_MIGRATION_ENABLED` is false in this change.** The migration rewrites what is
 * stored, and the rest of the application still queries owner fields with `ObjectId`s: running
 * it before every read and write path has moved to the person key (ADR 0161 step 1) would orphan
 * every row. Nothing below runs against a live database while the constant is false: the runner
 * entry is not registered (no `migrationResults` row is written), the window never opens, and `ownerKeysForUserId` answers the `ObjectId`
 * alone. The change that retypes the application flips it.
 */
import { ObjectId } from "mongodb";

import { collections } from "#lib/server/database.ts";
import { PERSON_KEY_MIGRATION_ID } from "#lib/types/PersonKeyMigration.ts";
import type { User } from "#lib/types/User.ts";

/** A person's key in a per-user row: the gateway id, or the hex of Cerea's own user id. */
export type PersonId = string;

export const PERSON_KEY_MIGRATION_ENABLED = false;

let enabledOverride: boolean | undefined;

/** For specs only: switch the re-key on or off without editing the constant. `undefined` restores it. */
export function setPersonKeyMigrationEnabledForTests(value: boolean | undefined): void {
	enabledOverride = value;
}

export function personKeyMigrationEnabled(): boolean {
	return enabledOverride ?? PERSON_KEY_MIGRATION_ENABLED;
}

type KeyedUser = Pick<User, "_id" | "gatewayUserId">;

/** The key this user's rows are stored under once re-keyed. */
export function personKeyOf(user: KeyedUser): PersonId {
	return user.gatewayUserId ?? user._id.toHexString();
}

/**
 * Every key this user's rows may carry right now, the person key first.
 *
 * `windowOpen` is true while the re-key is running (`personKeyWindowOpen`). A user flagged
 * `personKeyPending` has no gateway id yet: their rows still carry the `ObjectId` (and, on an install
 * that ran without a gateway, possibly its hex), and nothing else, until their next login.
 */
export function ownerKeys(
	user: KeyedUser & Pick<User, "personKeyPending">,
	windowOpen: boolean
): (string | ObjectId)[] {
	if (user.personKeyPending || !user.gatewayUserId) {
		return [user._id, user._id.toHexString()];
	}
	return windowOpen ? [user.gatewayUserId, user._id] : [user.gatewayUserId];
}

/** Whether the re-key's progress record says it is not finished. False when it is not enabled, and without a gateway. */
export async function personKeyWindowOpen(): Promise<boolean> {
	if (!personKeyMigrationEnabled()) return false;
	// Loaded when used: `gatewayLogin.ts` imports this module (to pause its merges), and a static
	// import back would make the two a cycle.
	const { isGatewayPreset } = await import("./gatewayLogin");
	if (!isGatewayPreset()) return false;
	const record = await collections.personKeyMigration.findOne(
		{ _id: PERSON_KEY_MIGRATION_ID },
		{ projection: { state: 1 } }
	);
	return record?.state !== "done";
}

/**
 * The keys to read a user's rows by, from their `ObjectId`. Only the `ObjectId` while the re-key is
 * not enabled, so a caller that adopts this today behaves exactly as before.
 */
export async function ownerKeysForUserId(userId: ObjectId): Promise<(string | ObjectId)[]> {
	if (!personKeyMigrationEnabled()) return [userId];
	const user = await collections.users.findOne(
		{ _id: userId },
		{ projection: { gatewayUserId: 1, personKeyPending: 1 } }
	);
	if (!user) return [userId];
	return ownerKeys(user as User, await personKeyWindowOpen());
}

/**
 * A write's filter during the window: the rest of the row's key, plus the owner in any of its keys.
 * `{ userId: { $in: [...] } }` matches an `ObjectId` and a string in one clause.
 */
export function windowedFilter(
	field: string,
	keys: readonly (string | ObjectId)[],
	rest: Record<string, unknown> = {}
): Record<string, unknown> {
	return { ...rest, [field]: { $in: [...keys] } };
}

/** The `$set` that goes with `windowedFilter`: the owner field takes the new key, so the row is re-keyed by being written. */
export function windowedSet(
	field: string,
	newKey: PersonId,
	set: Record<string, unknown> = {}
): Record<string, unknown> {
	return { ...set, [field]: newKey };
}

/**
 * The key a window-time write sets on a user's row, or `undefined` while the re-key is not enabled
 * (the caller then keeps writing what it always wrote) and for a user with no gateway id yet.
 */
export async function windowWriteKeyForUserId(userId: ObjectId): Promise<PersonId | undefined> {
	if (!personKeyMigrationEnabled()) return undefined;
	const user = await collections.users.findOne(
		{ _id: userId },
		{ projection: { gatewayUserId: 1 } }
	);
	return user?.gatewayUserId || undefined;
}
