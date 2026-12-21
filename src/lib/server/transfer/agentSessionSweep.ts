/**
 * The sweep of agent artifacts whose session is gone from its machine (ADR 0150 item 3).
 *
 * A session deleted through Cerea is handled where it is deleted. A session that disappears some
 * other way (removed on the computer, from another browser, by the agent) is found here: the
 * copies of a session are deleted when the machine, while it is online, lists its sessions without
 * that one, the listing was complete, and the session stays missing for `MISSING_DAYS` days.
 *
 * Two things keep it from deleting what a user still has:
 * - a machine that is offline, or whose listing says it is not complete, changes nothing (neither
 *   starts nor advances a clock);
 * - after the days have passed, the machine is asked for the session itself: only a `not_found`
 *   deletes. A session the listing leaves out but the machine still knows (an archived one, or one
 *   cut off a long listing) starts over.
 */
import { logger } from "#lib/server/logger.ts";
import { OpError } from "#lib/types/machineProtocol.ts";
import type { Session } from "#lib/types/machineProtocol.ts";
import { isSessionAlreadyGone } from "#lib/server/code/sessionRemoval.ts";
import { clearScopeMissing, deleteScope, listAgentScopes, markScopeMissing } from "./fileRegistry";

export const MISSING_DAYS = 7;
const MISSING_MS = MISSING_DAYS * 24 * 60 * 60 * 1000;

/** What the sweep asks of a machine. */
export interface SweepLink {
	sessionList(): Promise<{ sessions: Pick<Session, "id">[]; complete?: boolean | null }>;
	sessionGet(args: { sessionId: string }): Promise<unknown>;
}

export interface SweepWorld {
	isOnline(deviceId: string): boolean;
	link(deviceId: string): SweepLink;
}

export interface SweepResult {
	/** Scopes deleted. */
	deleted: number;
	/** Scopes newly found missing. */
	marked: number;
	/** Devices skipped (offline, listing failed or not complete). */
	skipped: number;
}

export async function sweepAgentSessions(
	world: SweepWorld,
	now = new Date()
): Promise<SweepResult> {
	const result: SweepResult = { deleted: 0, marked: 0, skipped: 0 };
	const byDevice = new Map<string, Awaited<ReturnType<typeof listAgentScopes>>>();
	for (const row of await listAgentScopes()) {
		byDevice.set(row.deviceId, [...(byDevice.get(row.deviceId) ?? []), row]);
	}
	for (const [deviceId, rows] of byDevice) {
		if (!world.isOnline(deviceId)) {
			result.skipped++;
			continue;
		}
		const link = world.link(deviceId);
		let listed: Set<string>;
		try {
			const listing = await link.sessionList();
			// `complete: false` is the machine saying the listing was cut (a page limit): a session
			// missing from it is not known to be gone. Absent means no cut is reported.
			if (listing.complete === false) {
				result.skipped++;
				continue;
			}
			listed = new Set(listing.sessions.map((s) => s.id));
		} catch {
			result.skipped++;
			continue;
		}
		for (const row of rows) {
			const scope = {
				kind: "agentSession" as const,
				deviceId: row.deviceId,
				sessionId: row.sessionId,
			};
			if (listed.has(row.sessionId)) {
				if (row.missingSince) await clearScopeMissing(row.userId, scope);
				continue;
			}
			if (!row.missingSince) {
				await markScopeMissing(row.userId, scope, now);
				result.marked++;
				continue;
			}
			if (now.getTime() - row.missingSince.getTime() < MISSING_MS) continue;
			try {
				await link.sessionGet({ sessionId: row.sessionId });
				// The machine still has it: not gone.
				await clearScopeMissing(row.userId, scope);
			} catch (err) {
				if (err instanceof OpError && isSessionAlreadyGone(err)) {
					await deleteScope(row.userId, scope);
					result.deleted++;
				} else {
					logger.warn({ err, deviceId }, "agent_session_sweep_check_failed");
				}
			}
		}
	}
	return result;
}
