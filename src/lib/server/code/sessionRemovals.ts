/**
 * Deleting the sessions a deleted chat owned (`agentSessionRemovals`). The rows are written before
 * the chat goes and stay until the computer has confirmed, so nothing is forgotten while a computer
 * is off: it waits with no limit and runs when the computer is back. While a row waits, its session
 * is hidden from every list.
 *
 * The computer links live in one process (the panel assumes one replica), so an instance takes
 * only the rows of computers connected to it; the lease keeps two instances off one row.
 */
import { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import { claim, every, type JobFields } from "#lib/server/jobs/index.ts";
import { agentFeedHide } from "#lib/server/code/agentFeed.ts";
import { recordCodeAuditRow } from "#lib/server/code/audit.ts";
import { deleteCodeSession } from "#lib/server/code/deleteSession.ts";
import {
	isMachineOnline,
	MachineLink,
	subscribeDeviceConnection,
} from "#lib/server/code/machines.ts";
import {
	releaseOwnedSessions,
	sessionKey,
	sessionLinks,
	startedFrom,
	unownedExpiry,
} from "#lib/server/code/ownedSessions.ts";
import { lookUpSession } from "#lib/server/code/sessionRemoval.ts";
import { codeAgentsAllowedFor, codeAgentsEnabled } from "#lib/server/codeEnabled.ts";
import { ownerFilterValue, writeOwnerKey } from "#lib/server/identity/personKey.ts";
import type { AgentSessionRemoval } from "#lib/types/AgentSessionRemoval.ts";
import type { CodeDevice } from "#lib/types/CodeAgent.ts";
import type { OwnerKey } from "#lib/types/OwnerKey.ts";
import { OpError, type Session } from "#lib/types/machineProtocol.ts";

const PASS_MS = 30_000;
/** The first retry, doubled after each failure. */
const RETRY_FIRST_MS = 30_000;
/** Tries while the computer was online before the session is left as it is. */
export const MAX_TRIES = 5;
/** How long one instance has a row to itself: longer than its deletes can take. */
const LEASE_MS = 5 * 60_000;

const FIELDS: JobFields = { until: "nextTryAt", attempts: "attempts" };

export type ChatSessions = "delete" | "keep";

export interface DeletingChats {
	/** Absent means keep. */
	agents?: ChatSessions;
	/** Called when there are sessions to delete, before anything is touched: may refuse. */
	beforeDeletingSessions?: () => void;
}

/**
 * Deletes chats with `remove`, and settles what happens to the sessions they own: queued to be
 * deleted (`agents: "delete"`, for a user who has coding agents) or left as ordinary sessions.
 * The queue is written first; when that fails nothing is deleted.
 */
export async function deletingChats<T>(
	locals: App.Locals,
	chatIds: ObjectId[],
	{ agents = "keep", beforeDeletingSessions }: DeletingChats,
	remove: () => Promise<T>
): Promise<T> {
	const userId = locals.user?._id;
	if (!userId || !chatIds.length) return remove();
	const queued =
		agents === "delete" && codeAgentsEnabled() && (await codeAgentsAllowedFor(locals))
			? await queueOwnedSessions(userId, chatIds, beforeDeletingSessions)
			: [];
	let result: T;
	try {
		result = await remove();
	} catch (err) {
		// What is left of the chats keeps its sessions; what went anyway has its rows settled.
		const left = await collections.conversations
			.find({ _id: { $in: chatIds } })
			.project<{ _id: ObjectId }>({ _id: 1 })
			.toArray()
			.catch(() => chatIds.map((_id) => ({ _id })));
		const stay = new Set(left.map((chat) => String(chat._id)));
		await dropQueued(queued.filter((row) => stay.has(String(row.conversationId))));
		const gone = chatIds.filter((id) => !stay.has(String(id)));
		await releaseOwnedSessions(userId, gone).catch(() => undefined);
		await runQueued(queued.filter((row) => !stay.has(String(row.conversationId))));
		throw err;
	}
	await releaseOwnedSessions(userId, chatIds).catch((err) =>
		logger.error({ err }, "failed to give up the sessions of deleted chats")
	);
	await runQueued(queued);
	return result;
}

/** The sessions of the user's paired computers that these chats own, written to the queue. */
export async function queueOwnedSessions(
	userId: ObjectId,
	chatIds: ObjectId[],
	beforeDeletingSessions?: () => void
): Promise<AgentSessionRemoval[]> {
	const owner = await ownerFilterValue(userId);
	const devices = await collections.codeDevices
		.find({ userId: owner, status: "paired", "machine.mode": { $ne: "connectors" } })
		.project<{ _id: ObjectId }>({ _id: 1 })
		.toArray();
	if (!devices.length) return [];
	const owned = await collections.agentSessionChats
		.find({
			userId: owner,
			deviceId: { $in: devices.map((d) => String(d._id)) },
			startedIn: { $in: chatIds },
		})
		.toArray();
	if (!owned.length) return [];
	beforeDeletingSessions?.();
	const now = new Date();
	const stored = await writeOwnerKey(userId);
	const rows: AgentSessionRemoval[] = owned.map((row) => ({
		_id: new ObjectId(),
		userId: stored,
		deviceId: row.deviceId,
		sessionId: row.sessionId,
		title: row.title,
		conversationId: row.startedIn as ObjectId,
		queuedAt: now,
		attempts: 0,
		// Held back from the pass until the chat is gone.
		nextTryAt: new Date(now.getTime() + LEASE_MS),
		...(isMachineOnline(row.deviceId) ? {} : { waited: true }),
	}));
	try {
		for (const row of rows) {
			const where = { userId: stored, deviceId: row.deviceId, sessionId: row.sessionId };
			await collections.agentSessionRemovals.deleteMany(where);
			await collections.agentSessionRemovals.insertOne(row);
		}
	} catch (err) {
		await dropQueued(rows).catch(() => undefined);
		throw err;
	}
	return rows;
}

async function dropQueued(rows: AgentSessionRemoval[]): Promise<void> {
	if (!rows.length) return;
	await collections.agentSessionRemovals.deleteMany({ _id: { $in: rows.map((r) => r._id) } });
}

/** The chats are gone: the rows are due. Does not wait for any computer. */
async function runQueued(rows: AgentSessionRemoval[]): Promise<void> {
	if (!rows.length) return;
	for (const row of rows) watch(row);
	try {
		await collections.agentSessionRemovals.updateMany(
			{ _id: { $in: rows.map((r) => r._id) } },
			{ $set: { nextTryAt: new Date() } }
		);
	} catch (err) {
		// The lease runs out by itself.
		logger.warn({ err: String(err) }, "failed to make queued session deletions due");
	}
	kickSessionRemovals();
}

const watched = new Set<string>();

/** Hides the session from the event feed, and runs the queue when its computer connects. */
function watch({ deviceId, sessionId }: Pick<AgentSessionRemoval, "deviceId" | "sessionId">) {
	agentFeedHide(deviceId, sessionId, true);
	if (watched.has(deviceId)) return;
	watched.add(deviceId);
	subscribeDeviceConnection(deviceId, (online) => {
		if (online) kickSessionRemovals();
	});
}

/** The session ids of a computer that wait to be deleted. */
export async function queuedSessions(deviceId: string): Promise<Set<string>> {
	const rows = await collections.agentSessionRemovals
		.find({ deviceId })
		.project<{ sessionId: string }>({ sessionId: 1 })
		.toArray();
	return new Set(rows.map((row) => row.sessionId));
}

/** A computer's list without the sessions that wait to be deleted, and those they started. */
export async function withoutQueued(deviceId: string, sessions: Session[]): Promise<Session[]> {
	const first = await collections.agentSessionRemovals.findOne({ deviceId });
	if (!first) return sessions;
	const queued = await queuedSessions(deviceId);
	const links = await sessionLinks(first.userId, deviceId);
	const hidden = new Set(queued);
	for (const id of queued) {
		for (const session of startedFrom(
			deviceId,
			id,
			sessions,
			(key) => links.get(key) !== undefined
		)) {
			hidden.add(session.id);
		}
	}
	return sessions.filter((s) => !hidden.has(s.id) && !(s.parentId && hidden.has(s.parentId)));
}

/** goose gives a deleted session's id out again: a waiting delete is not the new one's. */
export async function forgetQueuedRemoval(
	userId: OwnerKey,
	deviceId: string,
	sessionId: string
): Promise<void> {
	agentFeedHide(deviceId, sessionId, false);
	await collections.agentSessionRemovals.deleteMany({
		userId: await ownerFilterValue(userId),
		deviceId,
		sessionId,
	});
}

/** The computer was removed: nothing is left to delete there. */
export async function dropDeviceRemovals(deviceId: string): Promise<void> {
	await collections.agentSessionRemovals.deleteMany({ deviceId });
}

async function finish(row: AgentSessionRemoval): Promise<void> {
	await collections.agentSessionRemovals.deleteOne({ _id: row._id });
	agentFeedHide(row.deviceId, row.sessionId, false);
}

/** One delete, with the panel's calls and the audit row. Done or already gone both return. */
async function remove(
	row: AgentSessionRemoval,
	device: CodeDevice,
	link: MachineLink,
	sessionId: string
): Promise<void> {
	const audit = {
		action: "agent.delete",
		deviceId: row.deviceId,
		sessionId,
		conversationId: row.conversationId.toString(),
	};
	try {
		const outcome = await deleteCodeSession(link, device, sessionId);
		await recordCodeAuditRow(row.userId, {
			...audit,
			outcome: outcome === "gone" ? "already-gone" : "ok",
		});
	} catch (err) {
		await recordCodeAuditRow(row.userId, { ...audit, outcome: "failed" });
		throw err;
	}
}

async function attempt(row: AgentSessionRemoval, device: CodeDevice): Promise<void> {
	const link = new MachineLink(row.deviceId);
	const listing = await link.sessionList();
	// A folder that could not be listed may hold what it started. The last try goes ahead anyway.
	if (listing.complete === false && row.attempts < MAX_TRIES) {
		throw new OpError("backend", "The computer could not list all its sessions.");
	}
	if (row.waited) {
		let live = listing.sessions.find((s) => s.id === row.sessionId);
		if (!live && (listing.complete === false || listing.fromMemory)) {
			const looked = await lookUpSession(link, row.sessionId);
			if (looked.state === "unknown" || looked.state === "error") throw looked.err;
			if (looked.state === "there") live = looked.session;
		}
		// Made after the delete was asked: a new session under the old one's id.
		if (live && Date.parse(live.createdAt) > row.queuedAt.getTime()) return;
	}
	const links = await sessionLinks(row.userId, row.deviceId);
	const queued = await queuedSessions(row.deviceId);
	const children = startedFrom(
		row.deviceId,
		row.sessionId,
		listing.sessions,
		(key) => links.get(key) !== undefined || queued.has(key.slice(row.deviceId.length + 1))
	);
	for (const child of children) await remove(row, device, link, child.id);
	await remove(row, device, link, row.sessionId);
}

/** Leaves the session on the computer, with no owner, so that it shows again. */
async function giveUpOn(row: AgentSessionRemoval, err: unknown): Promise<void> {
	await collections.agentSessionChats.updateMany(
		{
			userId: await ownerFilterValue(row.userId),
			deviceId: row.deviceId,
			sessionId: row.sessionId,
			detached: { $ne: true },
		},
		{ $set: { startedIn: null, expiresAt: unownedExpiry() } }
	);
	await finish(row);
	logger.warn(
		{ err: String(err), key: sessionKey(row.deviceId, row.sessionId), attempts: row.attempts },
		"a deleted chat's session could not be deleted; it is left on its computer"
	);
}

async function runRow(row: AgentSessionRemoval, clock: () => Date): Promise<void> {
	const device = await collections.codeDevices.findOne({
		_id: new ObjectId(row.deviceId),
		userId: await ownerFilterValue(row.userId),
		status: "paired",
	});
	if (!device) return finish(row);
	try {
		await attempt(row, device);
	} catch (err) {
		if (!isMachineOnline(row.deviceId)) {
			// Not a try: it went away. It waits for it, and then checks the id.
			await collections.agentSessionRemovals.updateOne(
				{ _id: row._id },
				{ $set: { nextTryAt: clock(), waited: true }, $inc: { attempts: -1 } }
			);
			return;
		}
		if ((err instanceof OpError && err.code === "unsupported") || row.attempts >= MAX_TRIES) {
			return giveUpOn(row, err);
		}
		logger.info({ err: String(err), sessionId: row.sessionId }, "session delete will be retried");
		await collections.agentSessionRemovals.updateOne(
			{ _id: row._id },
			{
				$set: {
					nextTryAt: new Date(clock().getTime() + RETRY_FIRST_MS * 2 ** (row.attempts - 1)),
				},
			}
		);
		return;
	}
	await finish(row);
}

/** One pass: every due row of a connected computer, one at a time. */
export async function runSessionRemovals(clock = () => new Date()): Promise<void> {
	const tried: ObjectId[] = [];
	for (;;) {
		const online = (await collections.agentSessionRemovals.distinct("deviceId")).filter((id) =>
			isMachineOnline(id)
		);
		if (!online.length) return;
		const now = clock();
		const row = await claim(collections.agentSessionRemovals, FIELDS, {
			filter: { _id: { $nin: tried }, deviceId: { $in: online }, nextTryAt: { $lte: now } },
			ttlMs: LEASE_MS,
			now,
			sort: { nextTryAt: 1 },
		});
		if (!row) return;
		tried.push(row._id);
		await runRow(row, clock).catch((err) =>
			logger.error({ err, sessionId: row.sessionId }, "session delete pass failed for a row")
		);
	}
}

let running: Promise<void> | null = null;
let again = false;

/** Runs a pass now, or one more after the pass that is running. */
export function kickSessionRemovals(): Promise<void> {
	if (running) {
		again = true;
		return running;
	}
	running = (async () => {
		do {
			again = false;
			await runSessionRemovals();
		} while (again);
	})()
		.catch((err) => logger.error({ err }, "[code] session removal pass failed"))
		.finally(() => {
			running = null;
		});
	return running;
}

let stop: (() => void) | undefined;

export function startSessionRemovals(): void {
	stop ??= every(PASS_MS, kickSessionRemovals, "[code] session removal pass failed");
	// What waited through a restart is hidden again, and runs when its computer connects.
	void collections.agentSessionRemovals
		.find({})
		.toArray()
		.then((rows) => rows.forEach(watch))
		.catch((err) => logger.warn({ err }, "failed to read the queued session deletions"));
}
