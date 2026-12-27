/**
 * Administration -> Assistant -> Tool approvals (ADR 0147): what the chat's second option is on this
 * deployment, Allow or Auto, and for Auto the decision model, the threshold and the policy text.
 * One document for the whole deployment: users see one label and no reviewer settings.
 * Administrator only.
 */
import { error, json, type RequestHandler } from "@sveltejs/kit";
import { z } from "zod";
import { requireAdmin } from "#lib/server/admin.ts";
import { logger } from "#lib/server/logger.ts";
import { SettingsInvalid, autoPermissionsEnabled } from "#lib/server/agentReview.ts";
import { probeDecisionModels } from "#lib/server/agentReviewModels.ts";
import { getChatToolAutoConfig, saveChatToolAutoConfig } from "#lib/server/review/chatTools.ts";
import {
	CHAT_DEFAULT_INSTRUCTIONS,
	CHAT_FRAME_TOP,
	TRAILER,
	shownChatPolicy,
} from "#lib/server/review/policyText.ts";
import { INSTRUCTIONS_MAX, THRESHOLD_MAX, THRESHOLD_MIN } from "#lib/types/AgentReview.ts";

/** A field that is not sent stays as it is. */
const body = z.object({
	mode: z.enum(["allow", "auto"]).optional(),
	decisionModelId: z.string().trim().max(200).nullable().optional(),
	threshold: z.number().min(THRESHOLD_MIN).max(THRESHOLD_MAX).optional(),
	instructions: z
		.string()
		.max(INSTRUCTIONS_MAX + 200)
		.optional(),
});

async function view(token: string | undefined) {
	const cfg = await getChatToolAutoConfig();
	const probe = await probeDecisionModels(token);
	return {
		settings: {
			mode: cfg.mode,
			decisionModelId: cfg.decisionModelId,
			threshold: cfg.threshold,
			instructions: shownChatPolicy(cfg.instructions),
		},
		/** The fixed prompt around the policy text and the default text, from the server's own constants. */
		frame: { top: CHAT_FRAME_TOP, bottom: TRAILER, defaultInstructions: CHAT_DEFAULT_INSTRUCTIONS },
		killSwitchOn: !autoPermissionsEnabled(),
		decisionModels: probe.models,
		catalogue: probe.configured ? (probe.reachable ? "ok" : "unreachable") : "no_gateway",
		limits: {
			instructionsMax: INSTRUCTIONS_MAX,
			thresholdMin: THRESHOLD_MIN,
			thresholdMax: THRESHOLD_MAX,
		},
	};
}

export const GET: RequestHandler = async ({ locals }) => {
	await requireAdmin(locals);
	return json(await view(locals.token));
};

export const PUT: RequestHandler = async ({ locals, request }) => {
	const admin = await requireAdmin(locals);
	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		error(400, "Send { mode?: 'allow' | 'auto', decisionModelId?, threshold?, instructions? }.");
	}
	try {
		await saveChatToolAutoConfig(parsed.data);
	} catch (err) {
		if (err instanceof SettingsInvalid) error(400, err.message);
		throw err;
	}
	logger.info({ admin: admin.email, mode: parsed.data.mode }, "chat_tool_approval_changed");
	return json(await view(locals.token));
};
