import { randomUUID } from "node:crypto";
import { agentsMessages } from "#lib/codeContract.ts";
import { codeAttachmentKey } from "#lib/server/codeAttachments.ts";
import { callOp } from "#lib/server/code/panel/errors.ts";
import { promptAttachments } from "#lib/server/code/promptAttachments.ts";
import { codeFallback, codeRoute } from "#lib/server/code/panel/route.ts";

export const POST = codeRoute(agentsMessages, async (ctx) => {
	const body = await ctx.body();
	const sessionId = ctx.params.id;
	// Files the composer uploaded under this message id travel with the prompt. With no
	// messageId there can be none: the browser uploads under the id it then sends.
	const attachments = body.messageId
		? await promptAttachments(
				codeAttachmentKey(ctx.device._id.toHexString(), sessionId),
				body.messageId
			)
		: [];
	await callOp(() =>
		ctx.link.sessionPrompt({
			sessionId,
			text: body.text,
			clientMessageId: body.messageId ?? randomUUID(),
			...(attachments.length ? { attachments } : {}),
		})
	);
	return { ok: true };
});

export const fallback = codeFallback;
