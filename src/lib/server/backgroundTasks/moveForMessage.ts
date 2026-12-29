/**
 * A message the user sends while helpers work moves them to the background (ADR 0143, ADR 0172),
 * so that the reply can end and the message is read now, not when the last helper is done.
 *
 * The working helpers of one reply are watched together: moving only some of them would gain
 * nothing, the reply would still wait for the others. So all move or none does, and then each
 * helper's card says why the message waits. It is looked at again whenever the owner's doorbell
 * rings (a message added or taken back, a task that ended), when a helper starts or ends, and
 * every few seconds in case a ring was lost.
 */
import type { ObjectId } from "mongodb";
import { collections } from "#lib/server/database.ts";
import { logger } from "#lib/server/logger.ts";
import { getBus, POLL_MS } from "#lib/server/bus/index.ts";
import { liveChannel } from "#lib/server/bus/channels.ts";
import { writeOwnerKey } from "#lib/server/identity/personKey.ts";
import { isAppSessionId } from "#lib/server/appSignIn/sessionId.ts";

/** Why the helpers stay in the reply: no room for more tasks, or no access to run later. */
export type HeldBecause = "limit" | "access";

export interface WatchedHelper {
	conversationId: ObjectId;
	/** The reply it works for. */
	messageId: string;
	userId: ObjectId;
	/** The app that holds the reply, which then holds the task. */
	appSession?: string;
	/** Whether the reply would end for the message: not when its sender could not send it now. */
	wouldMakeWay?: () => Promise<boolean>;
	/** Move it. `release` gives back the room kept for its task, once that exists or is not needed. */
	move(ask: { appSession?: string; release: () => void }): void;
	/** A message waits and it cannot move; `undefined` once that is no longer so. */
	held(because: HeldBecause | undefined): void;
}

class ReplyWatch {
	private readonly helpers = new Set<WatchedHelper>();
	private stops: Array<() => void> = [];
	private looking = false;
	private again = false;

	constructor(
		private readonly key: string,
		private readonly reply: Pick<WatchedHelper, "conversationId" | "messageId" | "userId">
	) {}

	add(helper: WatchedHelper): void {
		this.helpers.add(helper);
		if (this.stops.length === 0) this.listen();
		this.look();
	}

	remove(helper: WatchedHelper): void {
		if (!this.helpers.delete(helper)) return;
		// One fewer to move: the others may fit now.
		if (this.helpers.size > 0) this.look();
		else this.close();
	}

	private listen(): void {
		const { userId } = this.reply;
		const on = (owner: { toString(): string }) =>
			getBus().subscribe(liveChannel({ userId: owner }), () => this.look());
		this.stops.push(on(userId));
		const poll = setInterval(() => this.look(), POLL_MS.liveFeed.up);
		poll.unref?.();
		this.stops.push(() => clearInterval(poll));
		// A row may be kept under the user's other key: whoever writes it rings that one.
		writeOwnerKey(userId)
			.then((owner) => {
				if (this.helpers.size === 0 || owner.toString() === userId.toString()) return;
				this.stops.push(on(owner));
				this.look();
			})
			.catch(() => undefined);
	}

	/** Looks now; calls while one look runs make one more after it. */
	private look(): void {
		if (this.looking) {
			this.again = true;
			return;
		}
		void this.lookUntilSettled();
	}

	private async lookUntilSettled(): Promise<void> {
		this.looking = true;
		try {
			do {
				this.again = false;
				await this.lookOnce();
			} while (this.again && this.helpers.size > 0);
		} catch (err) {
			logger.warn({ err: String(err) }, "helpers_move_for_message_failed");
		} finally {
			this.looking = false;
		}
	}

	private async lookOnce(): Promise<void> {
		const { conversationId, messageId, userId } = this.reply;
		const message = await collections.waitingMessages.findOne(
			{ conversationId, waitsFor: messageId, state: "waiting" },
			{ projection: { sessionId: 1 }, sort: { createdAt: 1, _id: 1 } }
		);
		const wanted = [...this.helpers];
		if (!message || wanted.length === 0) return this.hold(undefined);
		// It could not go now: the reply goes on, and better with what the helpers find.
		if ((await wanted[0].wouldMakeWay?.()) === false) return this.hold(undefined);

		// Loaded here: they import the helper's own tool.
		const { backgroundToken } = await import("#lib/server/schedules/chatTurn.ts");
		const { reserveTaskRoom } = await import("./store");
		const appSession =
			wanted[0].appSession ?? (isAppSessionId(message.sessionId) ? message.sessionId : undefined);
		// In the reply it can finish on the user's own sign-in: not given up for a run that could not.
		const access = await backgroundToken(userId, appSession);
		if (!access.ok) return this.hold("access");
		const room = await reserveTaskRoom(userId, wanted.length);
		if (!room) return this.hold("limit");
		for (const [i, helper] of wanted.entries()) {
			// Finished meanwhile.
			if (!this.helpers.has(helper)) room[i]();
			else {
				this.helpers.delete(helper);
				helper.move({ ...(appSession ? { appSession } : {}), release: room[i] });
			}
		}
		if (this.helpers.size === 0) this.close();
	}

	private hold(because: HeldBecause | undefined): void {
		for (const helper of this.helpers) helper.held(because);
	}

	private close(): void {
		for (const stop of this.stops) stop();
		this.stops = [];
		if (watches.get(this.key) === this) watches.delete(this.key);
	}
}

const watches = new Map<string, ReplyWatch>();

/** Watch a working helper until the function returned is called. */
export function watchForMessage(helper: WatchedHelper): () => void {
	const key = `${helper.conversationId.toString()}:${helper.messageId}`;
	let watch = watches.get(key);
	if (!watch) watches.set(key, (watch = new ReplyWatch(key, helper)));
	const joined = watch;
	joined.add(helper);
	return () => joined.remove(helper);
}
