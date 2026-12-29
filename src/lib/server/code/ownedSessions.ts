/**
 * A chat owns the coding-agent sessions it started (`agentSessionChats.startedIn`), and those they
 * started on the same computer (the nearest link: `spawnChain`, `chatOfChain`). What that takes
 * besides the rows `chatWake.ts` writes: how long a row lives, who has an owner, giving ownership
 * up, and taking over the sessions of one the chat deletes.
 */
import { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";
import { toSession } from "#lib/server/code/panel/mappers.ts";
import { ownerFilterValue, writeOwnerKey } from "#lib/server/identity/personKey.ts";
import type { AgentSessionChat } from "#lib/types/AgentWake.ts";
import type { OwnerKey } from "#lib/types/OwnerKey.ts";
import type { Session } from "#lib/types/machineProtocol.ts";
import { spawnChain } from "#lib/utils/sessionMark.ts";

/** How long a row with no owner is kept after its last prompt. */
export const UNOWNED_LINK_MS = 30 * 24 * 60 * 60 * 1000;

export const unownedExpiry = (from = new Date()) => new Date(from.getTime() + UNOWNED_LINK_MS);

export const sessionKey = (deviceId: string, sessionId: string) => `${deviceId}:${sessionId}`;

/** What a row says of its session's owner: a chat, `null` when the user kept it as its own, or
 * nothing (the walk up goes on). */
export function linkOfRow(
	row: Pick<AgentSessionChat, "startedIn" | "detached">
): string | null | undefined {
	if (row.detached) return null;
	return row.startedIn ? String(row.startedIn) : undefined;
}

/** `linkOfRow` of every row of one computer, by `sessionKey`. */
export async function sessionLinks(
	userId: OwnerKey,
	deviceId: string
): Promise<Map<string, string | null | undefined>> {
	const rows = await collections.agentSessionChats
		.find({ userId: await ownerFilterValue(userId), deviceId })
		.project<Pick<AgentSessionChat, "sessionId" | "startedIn" | "detached">>({
			sessionId: 1,
			startedIn: 1,
			detached: 1,
		})
		.toArray();
	return new Map(rows.map((row) => [sessionKey(deviceId, row.sessionId), linkOfRow(row)]));
}

/**
 * The sessions that came from `rootId` and have no owner of their own on the way: they go where it
 * goes. Its subagents are left out (they go with their session), as is what `stops` says has its
 * own fate. The deepest come first.
 */
export function startedFrom(
	deviceId: string,
	rootId: string,
	sessions: Session[],
	stops: (key: string) => boolean
): Session[] {
	const agents = sessions.map(toSession);
	const root = sessionKey(deviceId, rootId);
	const found = new Map<string, { session: Session; depth: number }>();
	for (const session of sessions) {
		if (session.parentId || session.id === rootId) continue;
		const chain = spawnChain(deviceId, session.id, agents);
		for (const [depth, key] of chain.entries()) {
			if (key === root) found.set(session.id, { session, depth });
			if (key === root || stops(key)) break;
		}
	}
	return [...found.values()].sort((a, b) => b.depth - a.depth).map(({ session }) => session);
}

/**
 * These chats are gone and their sessions stay: they have no owner any more, and their rows
 * expire like any other.
 */
export async function releaseOwnedSessions(userId: OwnerKey, chatIds: ObjectId[]): Promise<void> {
	if (!chatIds.length) return;
	await collections.agentSessionChats.updateMany(
		{ userId: await ownerFilterValue(userId), startedIn: { $in: chatIds } },
		{ $set: { startedIn: null, expiresAt: unownedExpiry() } }
	);
}

/** What a new row says of a session: its names as the computer has them now. */
export interface SessionNames {
	workspaceId: string;
	workspace: string;
	machine: string;
	title: string;
}

/**
 * "Keep as its own session": this one has no owner from now on. False when it had none. A session
 * that belongs to a chat only through the one that started it is told apart by the computer's list,
 * which `listing` reads; a session with a link of its own needs no computer.
 */
export async function detachSession(
	userId: OwnerKey,
	deviceId: string,
	sessionId: string,
	listing: () => Promise<{ sessions: Session[]; machine: string }>
): Promise<boolean> {
	const owner = await ownerFilterValue(userId);
	const where = { userId: owner, deviceId, sessionId };
	const chatExists = async (id: string) =>
		(await collections.conversations.countDocuments(
			{ _id: new ObjectId(id), userId: owner },
			{ limit: 1 }
		)) > 0;
	const row = await collections.agentSessionChats.findOne(where);
	if (row?.detached) return false;
	const set = { startedIn: null, detached: true };
	const own = row ? linkOfRow(row) : undefined;
	if (own && (await chatExists(own))) {
		await collections.agentSessionChats.updateMany(where, {
			$set: set,
			$unset: { expiresAt: "" },
		});
		return true;
	}
	const { sessions, machine } = await listing();
	const session = sessions.find((s) => s.id === sessionId);
	if (!session) return false;
	const links = await sessionLinks(userId, deviceId);
	let inherited: string | null | undefined;
	for (const key of spawnChain(deviceId, sessionId, sessions.map(toSession)).slice(1)) {
		inherited = links.get(key);
		if (inherited !== undefined) break;
	}
	if (!inherited || !(await chatExists(inherited))) return false;
	const now = new Date();
	await collections.agentSessionChats.updateOne(
		row ? where : { ...where, userId: await writeOwnerKey(userId) },
		{
			$set: set,
			$unset: { expiresAt: "" },
			// No chat prompted it, so none is named and nothing wakes.
			$setOnInsert: {
				conversationId: new ObjectId(),
				stopped: true,
				workspaceId: session.workspaceId,
				workspace: "",
				machine,
				title: session.title,
				createdAt: now,
				updatedAt: now,
			},
		},
		{ upsert: true }
	);
	return true;
}

/**
 * A chat deletes one of its sessions (`agent_delete`): the sessions that one started stay the
 * chat's, each with a row of its own. `sessions` is the computer's list from before the delete.
 * Nothing is taken over when the chat was deleted meanwhile: a row naming it would never expire.
 */
export async function adoptStartedSessions(
	userId: OwnerKey,
	conversationId: ObjectId,
	deviceId: string,
	deletedId: string,
	sessions: Session[],
	machine: string
): Promise<void> {
	const links = await sessionLinks(userId, deviceId);
	const owner = await writeOwnerKey(userId);
	const now = new Date();
	const started = startedFrom(deviceId, deletedId, sessions, (key) => links.get(key) !== undefined);
	const chatThere = await collections.conversations.countDocuments(
		{ _id: conversationId, userId: await ownerFilterValue(userId) },
		{ limit: 1 }
	);
	if (!chatThere) return;
	for (const session of started) {
		const where = { userId: await ownerFilterValue(userId), deviceId, sessionId: session.id };
		const row = await collections.agentSessionChats.findOne(where);
		if (row) {
			// Only a row that says nothing of an owner (a prompt's).
			await collections.agentSessionChats.updateMany(
				{ ...where, startedIn: null, detached: { $ne: true } },
				{ $set: { startedIn: conversationId }, $unset: { expiresAt: "" } }
			);
			continue;
		}
		await collections.agentSessionChats.updateOne(
			{ ...where, userId: owner },
			{
				$setOnInsert: {
					conversationId,
					startedIn: conversationId,
					// It woke nothing before, and does not start to.
					stopped: true,
					workspaceId: session.workspaceId,
					workspace: "",
					machine,
					title: session.title,
					createdAt: now,
					updatedAt: now,
				},
			},
			{ upsert: true }
		);
	}
}
