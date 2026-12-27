/**
 * Whether a relayed call needs a card (ADR 0121): the caller session's step and the user's
 * "agents (coordination)" row decide it, and every read failure or doubt is a card.
 *
 * The step is never the caller computer's word alone. Cerea also needs its own record that the user
 * put that session on the step, and takes the stricter of the two. The record is the /code audit
 * trail, which every place Cerea sets a step for the user writes: the composer and the API
 * (`permission.mode`, outcome `sent`), the chat's `agent_start` (outcome `ok`) and a scheduled run
 * whose step a person chose. A row that is missing (it expires after 90 days, or its write failed)
 * only means a card, so a best-effort trail is safe to lean on here.
 */
import { ObjectId } from "mongodb";
import { getUserReviewSettings } from "#lib/server/agentReview.ts";
import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import { MachineLink, deviceMachineCapabilities } from "#lib/server/code/machines.ts";
import { createdAt } from "#lib/server/code/startingChat.ts";
import { ownerFilterValue } from "#lib/server/identity/personKey.ts";
import type { ReviewAnswerer } from "#lib/types/AgentReview.ts";
import type { RelayOp } from "#lib/types/CodeRelay.ts";
import type { Session } from "#lib/types/machineProtocol.ts";
import { looser, wordOf, type Word } from "./facts";

export type RelayRoute = "run" | "review" | "card";

/**
 * The one exception to the rows: on Auto, a message to a session on Allow is the user's to approve,
 * because it borrows more power than the sender has. Delete this and its use to drop it.
 */
export function borrowsPower(op: RelayOp, step: Word, targetWord: string | undefined): boolean {
	return step === "auto" && op === "send" && targetWord === "allow";
}

/** What a call from a session on `step` gets. `row` is the user's own agents row. */
export function routeFor(input: {
	step: Word | null;
	row: ReviewAnswerer | null;
	op: RelayOp;
	targetWord: string | undefined;
}): RelayRoute {
	const { step, row, op, targetWord } = input;
	if (step === "allow") return "run";
	if (step !== "auto" || borrowsPower(op, step, targetWord)) return "card";
	if (row === "run") return "run";
	return row === "reviewer" ? "review" : "card";
}

/** How far the computer's clock may run behind Cerea's before an old session's row could count. */
const CLOCK_SKEW_MS = 60_000;

const WORDS: Record<string, Word> = { deny: "plan", ask: "ask", auto: "auto", allow: "allow" };

/**
 * The step the newest audit row says the user put this session on, or null. Rows from before the
 * session existed are an earlier session's under the same id (goose reuses ids): the computer's
 * creation time bounds them, and so does Cerea's own creation record where it has one.
 */
async function recordedStep(
	userId: ObjectId,
	deviceId: string,
	session: Session
): Promise<Word | null> {
	const owner = await ownerFilterValue(userId);
	const born = Date.parse(session.createdAt);
	if (!Number.isFinite(born)) return null;
	const made = await createdAt(owner, deviceId, session.id);
	const row = await collections.codeAudit.findOne(
		{
			userId: owner,
			deviceId: new ObjectId(deviceId),
			sessionId: session.id,
			$or: [
				{ action: "permission.mode", outcome: "sent" },
				{ action: "agent.start", outcome: "ok" },
			],
			at: { $gte: new Date(Math.max(born - CLOCK_SKEW_MS, made?.getTime() ?? 0)) },
		},
		{ sort: { at: -1, _id: -1 }, projection: { mode: 1 } }
	);
	return (row?.mode && WORDS[row.mode]) || null;
}

/** How many `spawnedBy` links are followed to the session whose step a spawned one was given. */
const MAX_SPAWN_LINKS = 3;

/**
 * The step to act on for a calling session: the stricter of what its computer says now and what
 * Cerea recorded. Null when there is no record, or anything about it cannot be read.
 *
 * A session another one on the same computer started has no row of its own: galopin copies Allow,
 * and only Allow, to it, so the spawner's Allow is its record while it is still on Allow itself.
 */
export async function callerStep(
	userId: ObjectId,
	deviceId: string,
	sessionId: string
): Promise<Word | null> {
	const link = new MachineLink(deviceId);
	let { session } = await link.sessionGet({ sessionId });
	if (session.parentId) return null;
	const claim = wordOf(session);
	const own = await recordedStep(userId, deviceId, session);
	if (own) return looser(claim, own) ? own : claim;
	for (let hops = 0; hops < MAX_SPAWN_LINKS && claim === "allow"; hops++) {
		const spawner = session.spawnedBy;
		if (!spawner || spawner.computerId) break;
		({ session } = await link.sessionGet({ sessionId: spawner.sessionId }));
		const record = await recordedStep(userId, deviceId, session);
		if (record) return record === "allow" ? "allow" : null;
	}
	return null;
}

/** The route of one call, read now. Never throws: what cannot be read is a card. */
export async function relayRoute(
	userId: ObjectId,
	deviceId: string,
	sessionId: string,
	op: RelayOp,
	targetWord: string | undefined
): Promise<RelayRoute> {
	try {
		const step = await callerStep(userId, deviceId, sessionId);
		const row = step === "auto" ? (await getUserReviewSettings(userId)).perClass.agents : null;
		return routeFor({ step, row, op, targetWord });
	} catch (err) {
		logger.warn({ err: String(err), deviceId }, "relay: could not decide, asking the user");
		return "card";
	}
}

/**
 * Whether both computers can have a call settled without a card: an older caller refuses the rule's
 * reply, and an older target tells its agent the user approved the message.
 */
export function bothSettleByRule(callerDeviceId: string, targetDeviceId: string): boolean {
	return [callerDeviceId, targetDeviceId].every(
		(id) => deviceMachineCapabilities(id)?.relayedByRule === true
	);
}
