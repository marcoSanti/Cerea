import type { Message } from "#lib/types/Message.ts";
import type { TurnStatus } from "#lib/types/TurnState.ts";
import { turnStateOf } from "#lib/utils/generationState.ts";

/** How long a reader waits for the producer's final save, and how often it looks. */
export const PERSIST_WAIT_MS = 2000;
const PERSIST_STEP_MS = 100;
/** A turn that ended longer ago than this is not "being saved": its producer is gone. */
const RECENT_END_MS = 10_000;

/**
 * A producer ends a turn in two writes: the turn state document goes terminal
 * (and rings), then the message is saved with its final content and its own
 * terminal turn state. A reader landing between the two sees a message that is
 * still the mid-run copy (often empty), and `reconcileWithTurnState` would then
 * stamp that stale copy terminal: the open page shows an empty finished
 * message and, being terminal, never looks again. So when the document ended a
 * moment ago and the message does not carry that end itself, wait (bounded) for
 * the save. Returns true when the message caught up or the wait does not apply,
 * false when it ran out of time (the caller then reconciles as before).
 */
export async function awaitPersistedTurnEnd(opts: {
	status: TurnStatus;
	endedAt?: Date;
	/** The current last assistant message, read fresh from the database. */
	load: () => Promise<Message | undefined>;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
	maxMs?: number;
}): Promise<boolean> {
	if (opts.status !== "done" && opts.status !== "failed") return true;
	const now = opts.now ?? Date.now;
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	if (opts.endedAt && now() - opts.endedAt.getTime() > RECENT_END_MS) return true;
	const started = now();
	const maxMs = opts.maxMs ?? PERSIST_WAIT_MS;
	for (;;) {
		const message = await opts.load();
		if (!message || message.interrupted === true) return true;
		if (turnStateOf(message)?.state === opts.status) return true;
		if (now() - started >= maxMs) return false;
		await sleep(PERSIST_STEP_MS);
	}
}
