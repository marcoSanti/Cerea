/**
 * The map an Auto session carries is held by galopin, so it has to follow Auto's one policy
 * (`autoClassesFor`). This sends the current map to every session on Auto whose map differs, when:
 * the user picks or clears the approval model, the administrator's switch changes, a computer's
 * "never use the approval model" switch changes, and when a computer connects (which is also how an
 * offline computer, and every computer after an upgrade of Cerea, gets it).
 *
 * A visit that does not finish (the engine not up yet, one session refusing) is tried again while
 * the computer stays connected. Computers are visited side by side, so one that does not answer
 * delays no other. On one computer only one visit of a user's runs at a time, with at most one more
 * waiting that every later trigger shares: it starts after the running one has ended, so an older
 * map never arrives after a newer.
 */
import { AGENT_DEVICE_FILTER } from "#lib/server/code/deviceMode.ts";
import type { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import { autoClassesFor } from "#lib/server/agentReview.ts";
import {
	autoClassesForMachine,
	connectedAgentMachines,
	isMachineOnline,
	MachineLink,
	onAgentMachineReady,
} from "#lib/server/code/machines.ts";
import { ownerFilterValue } from "#lib/server/identity/personKey.ts";
import { OpError, PERMISSION_CLASSES, type AutoClasses } from "#lib/types/machineProtocol.ts";

export interface ResendDeps {
	/** The user's paired coding-agent computers. */
	devices: (userId: ObjectId) => Promise<string[]>;
	/** The connected coding-agent computers, of every user. */
	connected: () => Array<{ deviceId: string; userId: ObjectId }>;
	online: (deviceId: string) => boolean;
	link: (deviceId: string) => SessionLink & Pick<MachineLink, "sessionList">;
}

type SessionLink = Pick<MachineLink, "deviceId" | "sessionGet" | "sessionSetPermissionMode">;

const realDeps: ResendDeps = {
	devices: async (userId) =>
		(
			await collections.codeDevices
				.find({ userId: await ownerFilterValue(userId), status: "paired", ...AGENT_DEVICE_FILTER })
				.toArray()
		).map((d) => String(d._id)),
	connected: () => connectedAgentMachines(),
	online: (id) => isMachineOnline(id),
	link: (id) => new MachineLink(id),
};

/** The waits between tries of a visit that did not finish; the last one repeats. */
export const RETRY_MS = [2_000, 5_000, 15_000, 60_000, 300_000];

interface Visits {
	/** The visit to start after. */
	last: Promise<number>;
	/** The one not started yet. */
	waiting: Promise<number> | null;
}
const visits = new Map<string, Visits>();
const retries = new Map<string, { tries: number; timer?: ReturnType<typeof setTimeout> }>();

/** `run` after the visit under `key` that is running; callers until it starts share it. */
function coalesced(key: string, run: () => Promise<number>): Promise<number> {
	const slot = visits.get(key) ?? { last: Promise.resolve(0), waiting: null };
	if (slot.waiting) return slot.waiting;
	visits.set(key, slot);
	const next = slot.last.then(() => {
		slot.waiting = null;
		return run();
	});
	slot.last = slot.waiting = next;
	void next.then(() => {
		if (slot.last === next) visits.delete(key);
	});
	return next;
}

/** The same words for every kind; a kind a map does not name asks. */
function sameMap(a: AutoClasses, b: AutoClasses): boolean {
	return PERMISSION_CLASSES.every((c) => (a[c] ?? "ask") === (b[c] ?? "ask"));
}

/**
 * Give one session the current map, if it is on Auto and carries another. The session is read just
 * before the send, so that one the user moved to Plan or Ask is left there; `onlyIfAuto` has the
 * machine check the same under its own lock, where its galopin knows it. A subagent follows its root.
 */
async function bringUp(userId: ObjectId, link: SessionLink, sessionId: string): Promise<boolean> {
	return apply(userId, link, await rootSession(link, sessionId));
}

async function rootSession(link: SessionLink, sessionId: string) {
	let { session } = await link.sessionGet({ sessionId });
	if (session.parentId) {
		({ session } = await link.sessionGet({ sessionId: session.rootId || session.parentId }));
	}
	return session;
}

async function apply(
	userId: ObjectId,
	link: SessionLink,
	session: Awaited<ReturnType<typeof rootSession>>
): Promise<boolean> {
	if (session.permissionMode !== "ask" || !session.autoClasses) return false;
	const map = await autoClassesFor(userId, link.deviceId);
	// "rules" (Secret rules) only reaches a galopin that reads it (autoClassesForMachine).
	const deviceMap = autoClassesForMachine(link.deviceId, map) ?? map;
	if (sameMap(session.autoClasses, deviceMap)) return false;
	await link.sessionSetPermissionMode({
		sessionId: session.id,
		mode: "ask",
		autoClasses: deviceMap,
		onlyIfAuto: true,
	});
	return true;
}

const NOT_APPLIED =
	"Auto's current rules could not be applied to this session, so nothing was sent. Try again, or switch the session to Ask.";

/** Before a turn starts: the session's Auto map is the current one, or this throws and nothing is
 * sent. This also covers what no visit reached, and an older galopin's archived workspaces. */
export async function ensureAutoMap(
	userId: ObjectId,
	link: SessionLink,
	sessionId: string
): Promise<void> {
	// A session that cannot be read is not known to be on Auto, so that failure is said as it is.
	const session = await rootSession(link, sessionId);
	try {
		await apply(userId, link, session);
	} catch (err) {
		// Not connected, or no such session: the send would say the same, so say that.
		if (err instanceof OpError && (err.details?.notConnected || err.code === "not_found"))
			throw err;
		logger.warn({ err: String(err), deviceId: link.deviceId }, "review: Auto's map not applied");
		throw new OpError("unavailable", NOT_APPLIED);
	}
}

/** After a map was sent: a setting saved while it was on its way is applied. Never throws; a visit
 * with its retries takes over when this cannot. */
export async function settleAutoMap(
	userId: ObjectId,
	link: SessionLink,
	sessionId: string,
	sent: AutoClasses
): Promise<void> {
	try {
		const map = await autoClassesFor(userId, link.deviceId);
		if (sameMap(sent, autoClassesForMachine(link.deviceId, map) ?? map)) return;
		await bringUp(userId, link, sessionId);
	} catch (err) {
		logger.warn({ err: String(err), deviceId: link.deviceId }, "review: Auto's map not checked");
		void resendAutoMapToDevice(userId, link.deviceId);
	}
}

/** One computer's sessions on Auto. Never throws. `done` is false when another try is needed. */
async function visit(
	userId: ObjectId,
	deviceId: string,
	deps: ResendDeps
): Promise<{ updated: number; done: boolean }> {
	let updated = 0;
	let done = true;
	try {
		if (!deps.online(deviceId)) return { updated, done };
		const link = deps.link(deviceId);
		const { sessions, complete } = await link.sessionList({ includeArchived: true });
		if (complete === false) done = false;
		for (const s of sessions) {
			// Roots only (a subagent follows its root); only sessions on Auto now.
			if (s.parentId || s.permissionMode !== "ask" || !s.autoClasses) continue;
			try {
				// The listing decides which to look at; bringUp reads each again before it sends.
				const map = await autoClassesFor(userId, deviceId);
				if (sameMap(s.autoClasses, autoClassesForMachine(deviceId, map) ?? map)) continue;
				if (await bringUp(userId, link, s.id)) updated += 1;
			} catch (err) {
				done = false;
				logger.warn({ err: String(err), deviceId }, "review: could not give a session Auto's map");
			}
		}
	} catch (err) {
		done = false;
		logger.warn({ err: String(err), deviceId }, "review: could not refresh Auto on a machine");
	}
	return { updated, done };
}

/** Visit one computer, and book another try when the visit did not finish. */
function refresh(userId: ObjectId, deviceId: string, deps: ResendDeps): Promise<number> {
	const key = `${userId.toHexString()}:${deviceId}`;
	return coalesced(key, async () => {
		const { updated, done } = await visit(userId, deviceId, deps);
		const retry = retries.get(key) ?? { tries: 0 };
		if (done || !deps.online(deviceId)) {
			clearTimeout(retry.timer);
			retries.delete(key);
		} else if (!retry.timer) {
			const wait = RETRY_MS[Math.min(retry.tries, RETRY_MS.length - 1)];
			retry.tries += 1;
			retry.timer = setTimeout(() => {
				retry.timer = undefined;
				void refresh(userId, deviceId, deps);
			}, wait);
			// A retry must never hold the process open.
			(retry.timer as { unref?: () => void }).unref?.();
			retries.set(key, retry);
		}
		return updated;
	});
}

/** The user's computers. Returns how many sessions were updated. Never throws. */
export async function resendAutoMap(
	userId: ObjectId,
	deps: ResendDeps = realDeps
): Promise<number> {
	try {
		const counts = await Promise.all(
			(await deps.devices(userId)).map((deviceId) => refresh(userId, deviceId, deps))
		);
		return counts.reduce((sum, n) => sum + n, 0);
	} catch (err) {
		logger.warn({ err: String(err) }, "review: could not refresh Auto");
		return 0;
	}
}

/** One of the user's computers: its switch changed, or it connected. Never throws. */
export async function resendAutoMapToDevice(
	userId: ObjectId,
	deviceId: string,
	deps: ResendDeps = realDeps
): Promise<number> {
	try {
		if (!(await deps.devices(userId)).includes(deviceId)) return 0;
		return await refresh(userId, deviceId, deps);
	} catch (err) {
		logger.warn({ err: String(err), deviceId }, "review: could not refresh Auto on a machine");
		return 0;
	}
}

/** Every connected computer: the administrator's switch changed. Never throws. */
export async function resendAllAutoMaps(deps: ResendDeps = realDeps): Promise<number> {
	const counts = await Promise.all(
		deps.connected().map((m) => resendAutoMapToDevice(m.userId, m.deviceId, deps))
	);
	return counts.reduce((sum, n) => sum + n, 0);
}

let stop: (() => void) | undefined;
/** Give each computer the current map as it connects. Once per process. */
export function startAutoMapSync(deps: ResendDeps = realDeps): () => void {
	stop?.();
	stop = onAgentMachineReady((deviceId, userId) => {
		// A new connection starts the waits afresh.
		const key = `${userId.toHexString()}:${deviceId}`;
		clearTimeout(retries.get(key)?.timer);
		retries.delete(key);
		void resendAutoMapToDevice(userId, deviceId, deps);
	});
	return stop;
}
