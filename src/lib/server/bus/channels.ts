import type { ObjectId } from "mongodb";
import { getBus } from "./index";

/** An event was appended to a turn's log, or the turn changed state. */
export function turnChannel(conversationId: ObjectId | string, messageId: string): string {
	return `turn:${conversationId.toString()}:${messageId}`;
}

/** Some generation or turn state changed: every liveness feed re-reads. */
export const LIVE_CHANNEL = "live";

/** The turn's log grew (or its state changed): its tail wakes. Never throws. */
export function ringTurn(conversationId: ObjectId | string, messageId: string): void {
	getBus().publish(turnChannel(conversationId, messageId));
}

/** A turn's state moved: its tail and every liveness feed look again. */
export function ringTurnState(conversationId: ObjectId | string, messageId: string): void {
	ringTurn(conversationId, messageId);
	getBus().publish(LIVE_CHANNEL);
}

/** A generation began, ended or was interrupted: the liveness feeds look again. */
export function ringLive(): void {
	getBus().publish(LIVE_CHANNEL);
}
