import type { Message } from "#lib/types/Message.ts";

export function isMessageId(id: string): id is Message["id"] {
	return id.split("-").length === 5;
}
