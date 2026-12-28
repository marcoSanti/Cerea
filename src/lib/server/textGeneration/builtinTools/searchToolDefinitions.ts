/**
 * The model-facing wording of the two search tools (ADR 0139 and its extension): their names,
 * descriptions and argument schemas. No imports, so `scripts/routing-eval.ts` can offer a model
 * exactly what a chat offers it. A description stays under the prompt budget (1,200 characters).
 */
export const SEARCH_PAST_CHATS_TOOL_NAME = "search_past_chats";
export const SEARCH_KNOWLEDGE_TOOL_NAME = "search_knowledge";

/** Passages returned when the model gives no `limit`, and the most it may ask for. */
export const SEARCH_DEFAULT_LIMIT = 5;
export const SEARCH_MAX_LIMIT = 8;

const limitProperty = {
	type: "integer",
	minimum: 1,
	maximum: SEARCH_MAX_LIMIT,
	description: `How many passages (default ${SEARCH_DEFAULT_LIMIT}).`,
};

export const SEARCH_PAST_CHATS_DEFINITION = {
	name: SEARCH_PAST_CHATS_TOOL_NAME,
	description:
		"Search the user's own earlier chats in this project. Use it when the user refers to earlier work, a past " +
		"decision, or a command or result from another chat in this project. Do not use it for " +
		"what this chat or the project's notes already answer. Other members' chats are private and " +
		"never searched. Returns short passages, each with the chat's title, date and link.",
	parameters: {
		type: "object",
		properties: {
			query: {
				type: "string",
				description: "What to look for, in a few words that the earlier chat would contain.",
			},
			limit: limitProperty,
		},
		required: ["query"],
	},
} as const;

export const SEARCH_KNOWLEDGE_DEFINITION = {
	name: SEARCH_KNOWLEDGE_TOOL_NAME,
	description:
		"Search the project's files and knowledge bases this chat uses. Use it when the passages " +
		"already given do not answer the question (search again with different words), or to look " +
		"in a specific document or base the user names. Returns passages with their document and " +
		"base. Do not use it for what the passages already given answer.",
	parameters: {
		type: "object",
		properties: {
			query: { type: "string", description: "What to look for, in words the document would use." },
			limit: limitProperty,
			base: {
				type: "string",
				description: "Only this knowledge base (its name or id), when the user names one.",
			},
		},
		required: ["query"],
	},
} as const;
