/**
 * Whose words a past-chat transcript is.
 *
 * A project's space holds the transcripts of every member's chats and belongs to the project's
 * owner, so reaching the space says nothing about who may read a transcript in it: a chat is read
 * by the user who wrote it, and so is its transcript. The author is read from the conversation
 * each time, not kept on the document, so the rule covers transcripts indexed before it existed
 * and bases that are no longer a project's space.
 */
import { collections } from "#lib/server/database.ts";
import { ownerMatch } from "#lib/server/identity/personKey.ts";
import type { OwnerKey } from "#lib/types/OwnerKey.ts";
import type { KnowledgeDocument } from "#lib/types/VectorStore.ts";
import { CONVERSATION_SOURCE_PREFIX } from "./deleteDerived";

/** Whether a source reference is one the server gives to past chats. */
export const isTranscriptRef = (ref: unknown): boolean =>
	typeof ref === "string" && ref.startsWith(CONVERSATION_SOURCE_PREFIX);

/** The chat a document is the transcript of, if it is one. */
function transcriptOf(row: Pick<KnowledgeDocument, "sourceRef">): string | undefined {
	if (!row.sourceRef?.startsWith(CONVERSATION_SOURCE_PREFIX)) return undefined;
	const id = row.sourceRef.slice(CONVERSATION_SOURCE_PREFIX.length);
	return /^[0-9a-f]{24}$/.test(id) ? id : undefined;
}

/**
 * The ids of the documents among `rows` that are transcripts of chats none of these owner keys
 * wrote. A transcript whose chat is gone counts as one: nobody can say whose it was.
 */
export async function othersTranscripts(
	rows: Pick<KnowledgeDocument, "_id" | "sourceRef">[],
	reader: OwnerKey[]
): Promise<Set<string>> {
	const chats = new Map<string, string>();
	for (const row of rows) {
		const chat = transcriptOf(row);
		if (chat) chats.set(row._id.toString(), chat);
	}
	if (chats.size === 0) return new Set();
	// By reader, not by the chats' ids: an index holds that answer, where asking by id would read
	// each of those chats whole, messages and all.
	const own = await collections.conversations
		.find({ userId: ownerMatch(reader) }, { projection: { _id: 1 } })
		.toArray();
	const mine = new Set(own.map((row) => row._id.toString()));
	return new Set([...chats].filter(([, chat]) => !mine.has(chat)).map(([id]) => id));
}
