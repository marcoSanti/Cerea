import { ObjectId } from "mongodb";
import type { Collection } from "mongodb";
import type { Database } from "#lib/server/database.ts";
import { UNOWNED_LINK_MS } from "#lib/server/code/ownedSessions.ts";
import { startingChat } from "#lib/server/code/startingChat.ts";
import {
	deviceOwnerKeys,
	ownerFilterValue,
	ownerMatch,
	writeOwnerKey,
} from "#lib/server/identity/personKey.ts";
import { logger } from "#lib/server/logger.ts";
import type { AgentSessionChat } from "#lib/types/AgentWake.ts";
import { MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { collectAgentSessions } from "#lib/utils/agentSessions.ts";

export const MIGRATION_LASTING_SESSION_LINKS = new ObjectId("6a5d2f90c41b7e8d3a9b6c14");

type Db = Pick<
	ReturnType<Database["getCollections"]>,
	"agentSessionChats" | "conversations" | "codeDevices" | "codeAudit"
>;

/**
 * A chat now owns the sessions it started for as long as it exists, so rows expire by `expiresAt`
 * and only those with no owner have one. This gives it to the rows without an owner (a chat that
 * is gone owns nothing), and writes again the rows that had already expired, from the chats' own
 * "started" cards, where `startingChat` names that chat, but not for a session the audit says
 * was deleted since it was started.
 */
export async function lastingSessionLinks(db: Db): Promise<void> {
	const rows: Collection<AgentSessionChat> = db.agentSessionChats;

	const owners = await rows.distinct("startedIn", { startedIn: { $type: "objectId" } });
	const chats = await db.conversations
		.find({ _id: { $in: owners as ObjectId[] } })
		.project<{ _id: ObjectId }>({ _id: 1 })
		.toArray();
	const exists = new Set(chats.map((chat) => String(chat._id)));
	const gone = (owners as ObjectId[]).filter((id) => !exists.has(String(id)));
	if (gone.length) {
		await rows.updateMany({ startedIn: { $in: gone } }, { $set: { startedIn: null } });
	}

	await rows.updateMany({ startedIn: { $type: "objectId" } }, { $unset: { expiresAt: "" } });
	await rows.updateMany(
		{
			startedIn: { $not: { $type: "objectId" } },
			detached: { $ne: true },
			expiresAt: { $exists: false },
		},
		[{ $set: { expiresAt: { $add: [{ $ifNull: ["$updatedAt", "$$NOW"] }, UNOWNED_LINK_MS] } } }]
	);

	const carded = db.conversations
		.find({
			userId: { $exists: true },
			"messages.updates": {
				$elemMatch: { type: MessageUpdateType.AgentSession, action: "started" },
			},
		})
		.project<{
			_id: ObjectId;
			userId: AgentSessionChat["userId"];
			messages: Parameters<typeof collectAgentSessions>[0];
		}>({ userId: 1, "messages.updates": 1, "messages.createdAt": 1, "messages.updatedAt": 1 });
	for await (const chat of carded) {
		try {
			await rowsOfChat(rows, db, chat);
		} catch (err) {
			logger.warn({ err: String(err) }, "[MIGRATIONS] a chat's session links not written again");
		}
	}
}

async function rowsOfChat(
	rows: Collection<AgentSessionChat>,
	db: Db,
	chat: {
		_id: ObjectId;
		userId: AgentSessionChat["userId"];
		messages: Parameters<typeof collectAgentSessions>[0];
	}
): Promise<void> {
	const owner = await ownerFilterValue(chat.userId);
	for (const card of collectAgentSessions(chat.messages)) {
		const { deviceId, sessionId } = card;
		if (!card.started || !ObjectId.isValid(deviceId)) continue;
		if (await rows.countDocuments({ userId: owner, deviceId, sessionId }, { limit: 1 })) continue;
		const device = await db.codeDevices.findOne(
			{
				_id: new ObjectId(deviceId),
				userId: ownerMatch(await deviceOwnerKeys(chat.userId)),
				status: "paired",
			},
			{ projection: { _id: 1 } }
		);
		if (!device) continue;
		if (await deletedSinceStart(db, owner, deviceId, sessionId)) continue;
		const starter = await startingChat(chat.userId, deviceId, sessionId, chat._id);
		if (!starter?.equals(chat._id)) continue;
		const at = card.at ? new Date(card.at) : new Date();
		await rows.insertOne({
			_id: new ObjectId(),
			userId: await writeOwnerKey(chat.userId),
			deviceId,
			sessionId,
			conversationId: chat._id,
			startedIn: chat._id,
			// Its end woke nothing while the row was gone, and does not start to.
			stopped: true,
			title: card.title,
			machine: card.device,
			workspaceId: card.workspaceId,
			workspace: card.workspace,
			createdAt: at,
			updatedAt: at,
		});
	}
}

/** Whether an `agent.delete` (`agent_delete`, or a deleted chat's) removed the session after its
 * last `agent.start`. The panel's delete writes no audit row, so it cannot be told. */
async function deletedSinceStart(
	db: Db,
	owner: Awaited<ReturnType<typeof ownerFilterValue>>,
	deviceId: string,
	sessionId: string
): Promise<boolean> {
	const where = { userId: owner, deviceId: new ObjectId(deviceId), sessionId };
	const started = await db.codeAudit.findOne(
		{ ...where, action: "agent.start" },
		{ sort: { at: -1 }, projection: { at: 1 } }
	);
	const deleted = await db.codeAudit.findOne(
		{
			...where,
			action: "agent.delete",
			outcome: { $in: ["ok", "already-gone"] },
			...(started ? { at: { $gt: started.at } } : {}),
		},
		{ projection: { _id: 1 } }
	);
	return !!deleted;
}
