import { base } from "$app/paths";
import type { ObjectId } from "mongodb";
import { logger } from "$lib/server/logger";
import type { Caller } from "$lib/server/knowledge/service";
import { searchPastChats } from "$lib/server/projects";
import type { Project } from "$lib/types/Project";
import { fenceRetrievedPassages } from "../untrusted";
import type { BuiltinTool } from "./types";

export const SEARCH_PAST_CHATS_TOOL_NAME = "search_past_chats";

/** Passages returned when the model gives no `limit`, and the most it may ask for. */
export const PAST_CHATS_DEFAULT_LIMIT = 5;
export const PAST_CHATS_MAX_LIMIT = 8;

export const NO_PAST_CHAT_MATCH = "No earlier chat in this project matched.";

/**
 * Searching a project's earlier chats on demand (ADR 0139). The transcripts are indexed in the
 * project's space while its "index past chats" switch is on; they are no longer put on every
 * turn, the model asks for them when the user refers to earlier work.
 *
 * Offered by the caller only in a chat of a project that indexes its chats, with knowledge on and
 * a signed-in member (`projectForPastChats`, re-checked each turn). Who may read which chat is
 * `searchPastChats`'s rule (the space is read as it always was); the current chat is never
 * returned. Read-only, so no approval card. The output is other people's and earlier words:
 * fenced as retrieved content, and classed as external (`untrusted.ts`).
 */
const DESCRIPTION =
	"Search this project's earlier chats. Use it when the user refers to earlier work, a past " +
	"decision, or a command or result from another chat in this project. Do not use it for " +
	"what this chat or the project's notes already answer. Returns short passages, each with the " +
	"chat's title, date and link.";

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
				function: {
					name: SEARCH_PAST_CHATS_TOOL_NAME,
					description: DESCRIPTION,
					parameters: {
						type: "object",
						properties: {
							query: {
								type: "string",
								description:
									"What to look for, in a few words that the earlier chat would contain.",
							},
							limit: {
								type: "integer",
								minimum: 1,
								maximum: PAST_CHATS_MAX_LIMIT,
								description: `How many passages (default ${PAST_CHATS_DEFAULT_LIMIT}).`,
							},
						},
						required: ["query"],
					},
				},
			},

			async execute(args, ctx) {
				const query = typeof args.query === "string" ? args.query.trim() : "";
				if (!query) return { error: "Give a query: what to look for in the earlier chats." };
				if (!token || !ctx.userId) {
					return { error: "Searching earlier chats needs a signed-in user. Continue without it." };
				}
				const asked = Number(args.limit);
				const limit = Number.isFinite(asked)
					? Math.min(PAST_CHATS_MAX_LIMIT, Math.max(1, Math.trunc(asked)))
					: PAST_CHATS_DEFAULT_LIMIT;
				try {
					const hits = await searchPastChats({
						project: await currentProject(project),
						caller,
						token,
						query,
						limit,
						...(ctx.conversationId ? { excludeConversationId: ctx.conversationId } : {}),
					});
					if (hits.length === 0) return { resultText: NO_PAST_CHAT_MATCH };
					const text = hits
						.map((hit) => {
							const date = hit.date ? ` (${hit.date.slice(0, 10)})` : "";
							// Another member's chat is theirs alone: its words are the project's to search, its page is not.
							const link = hit.own
								? `${base}/conversation/${hit.conversationId}`
								: "another member's chat (no link)";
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
	const { collections } = await import("$lib/server/database");
	return (await collections.projects.findOne({ _id: project._id as ObjectId })) ?? project;
}
