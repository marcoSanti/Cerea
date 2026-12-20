import type { ExportConversationInput } from "./exportConversationMarkdown";
import { stripThink } from "#lib/utils/stripThink.ts";
import {
	collectExecutedFiles,
	collectGeneratedFiles,
	collectReasoning,
} from "./exportConversationMarkdown";
import { buildToolTimeline } from "#lib/utils/exportToolTimeline.ts";

/**
 * The JSON form of the conversation export: the same visible branch and the same tool timeline
 * as the Markdown file, one structured document. Images and files are references (type and
 * size), never bytes; the answer text is the message content as the model wrote it, with its
 * thinking moved to `reasoning`.
 */
export function exportConversationToJson(input: ExportConversationInput): string {
	const includeToolCalls = input.includeToolCalls ?? true;
	const messages = input.messages
		.filter((message) => message.from === "user" || message.from === "assistant")
		.map((message) => {
			const base = {
				id: message.id,
				role: message.from,
				...(message.createdAt ? { createdAt: toIso(message.createdAt) } : {}),
				attachments: (message.files ?? []).map((f) => ({ name: f.name, mimeType: f.mime })),
			};
			if (message.from === "user") return { ...base, content: message.content };
			const timeline = includeToolCalls ? buildToolTimeline(message) : undefined;
			const generated = [
				...collectGeneratedFiles(message),
				...collectExecutedFiles(message).filter((n) => !collectGeneratedFiles(message).includes(n)),
			];
			return {
				...base,
				...(input.model ? { model: input.model } : {}),
				reasoning: collectReasoning(message),
				content: stripThink(message.content),
				...(timeline ? { toolCalls: timeline.steps, events: timeline.events } : {}),
				generatedFiles: generated,
				interrupted: Boolean(message.interrupted),
			};
		});
	return `${JSON.stringify(
		{
			format: "cerea-conversation-export",
			version: 1,
			exportedAt: new Date().toISOString(),
			conversation: {
				id: input.conversationId,
				title: input.title.trim() || "Untitled conversation",
				...(input.model ? { model: input.model } : {}),
			},
			includesToolCalls: includeToolCalls,
			messages,
		},
		null,
		2
	)}\n`;
}

function toIso(value: Date | string | number): string {
	const date = value instanceof Date ? value : new Date(value);
	return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}
