import { tokenNow } from "../utils/freshAuth";
import { base } from "#lib/utils/base.ts";
import type { ObjectId } from "mongodb";
import { logger } from "#lib/server/logger.ts";
import type { Caller } from "#lib/server/knowledge/service.ts";
import { searchPastChats } from "#lib/server/projects.ts";
import type { Project } from "#lib/types/Project.ts";
import { fenceRetrievedPassages } from "../untrusted";
import type { BuiltinTool } from "./types";
import {
	SEARCH_DEFAULT_LIMIT,
	SEARCH_MAX_LIMIT,
	SEARCH_PAST_CHATS_DEFINITION,
	SEARCH_PAST_CHATS_TOOL_NAME,
} from "./searchToolDefinitions";

export {
	SEARCH_PAST_CHATS_TOOL_NAME,
	SEARCH_DEFAULT_LIMIT as PAST_CHATS_DEFAULT_LIMIT,
	SEARCH_MAX_LIMIT as PAST_CHATS_MAX_LIMIT,
};

export const NO_PAST_CHAT_MATCH = "No earlier chat in this project matched.";

/**
 * Searching a project's earlier chats on demand (ADR 0139). The transcripts are indexed in the
 * project's space while its "index past chats" switch is on; they are no longer put on every
 * turn, the model asks for them when the user refers to earlier work.
 *
 * Offered by the caller only in a chat of a project that indexes its chats, with knowledge on and
 * a signed-in member (`projectForPastChats`, re-checked each turn). Only the user's
 * own chats are searched (`searchPastChats`), never another member's, and never the current one.
 * Read-only, so no approval card. The output is earlier words, some of them from outside: fenced as retrieved content, and classed as external (`untrusted.ts`).
 */
export function createPastChatsBuiltins(params: {
	project: Project;
	caller: Caller;
	token: string | undefined;
}): BuiltinTool[] {
	const { project, caller, token } = params;
	return [
		{
			name: SEARCH_PAST_CHATS_TOOL_NAME,
			definition: {
				type: "function" as const,
				function: SEARCH_PAST_CHATS_DEFINITION,
			},

			async execute(args, ctx) {
				const query = typeof args.query === "string" ? args.query.trim() : "";
				if (!query) return { error: "Give a query: what to look for in the earlier chats." };
				if (!token || !ctx.userId) {
					return { error: "Searching earlier chats needs a signed-in user. Continue without it." };
				}
				const asked = Number(args.limit);
				const limit = Number.isFinite(asked)
					? Math.min(SEARCH_MAX_LIMIT, Math.max(1, Math.trunc(asked)))
					: SEARCH_DEFAULT_LIMIT;
				try {
					const hits = await searchPastChats({
						project: await currentProject(project),
						caller,
						token: await tokenNow(token, ctx.freshToken),
						query,
						limit,
						...(ctx.conversationId ? { excludeConversationId: ctx.conversationId } : {}),
					});
					if (hits.length === 0) return { resultText: NO_PAST_CHAT_MATCH };
					const text = hits
						.map((hit) => {
							const date = hit.date ? ` (${hit.date.slice(0, 10)})` : "";
							const link = `${base}/conversation/${hit.conversationId}`;
							return `## ${hit.title}${date}\nChat: ${link}\n${hit.text}`;
						})
						.join("\n\n");
					return { resultText: fenceRetrievedPassages("this project's past chats", text) };
				} catch (err) {
					logger.warn({ err: String(err) }, "past_chats_search_failed");
					return {
						error: "The earlier chats could not be searched right now. Continue without them.",
					};
				}
			},
		},
	];
}

/** The project row as it is now: its space may have been made since the turn began. */
async function currentProject(project: Project): Promise<Project> {
	if (project.memoryBaseId) return project;
	const { collections } = await import("#lib/server/database.ts");
	return (await collections.projects.findOne({ _id: project._id as ObjectId })) ?? project;
}
