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
import { PERMISSION_CLASSES, type AutoClasses } from "#lib/types/machineProtocol.ts";

export interface ResendDeps {
	/** The user's paired coding-agent computers. */
	devices: (userId: ObjectId) => Promise<string[]>;
	/** The connected coding-agent computers, of every user. */
	connected: () => Array<{ deviceId: string; userId: ObjectId }>;
	online: (deviceId: string) => boolean;
	link: (deviceId: string) => Pick<MachineLink, "sessionList" | "sessionSetPermissionMode">;
}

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
		const { sessions, complete } = await link.sessionList();
		if (complete === false) done = false;
		for (const s of sessions) {
			// Roots only (a subagent follows its root); only sessions on Auto now.
			if (s.parentId || s.permissionMode !== "ask" || !s.autoClasses) continue;
			try {
				// Read for each session: the settings may have changed again since the visit began.
				const map = await autoClassesFor(userId, deviceId);
				// "rules" (Secret rules) only reaches a galopin that reads it (autoClassesForMachine).
				const deviceMap = autoClassesForMachine(deviceId, map) ?? map;
				if (sameMap(s.autoClasses, deviceMap)) continue;
				await link.sessionSetPermissionMode({
					sessionId: s.id,
					mode: "ask",
					autoClasses: deviceMap,
				});
				updated += 1;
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
