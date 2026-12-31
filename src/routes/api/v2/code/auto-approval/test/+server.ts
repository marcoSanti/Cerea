/**
 * "Test on the standard cases" (ADR 0109): runs the trial cases against a model, with the fixed
 * threshold and policy text and the caller's own token, and shows the result. It records nothing
 * and gates nothing: a failing report never stops a save.
 */
import { error, json, type RequestHandler } from "@sveltejs/kit";
import { z } from "zod";
import { requireCodeAgents } from "#lib/server/codeDevices.ts";
import { reviewTester } from "#lib/server/agentReview.ts";
import { testReviewer } from "#lib/server/code/panel/autoApproval.ts";

const body = z.object({ decisionModelId: z.string().trim().min(1).max(200) });

export const POST: RequestHandler = async ({ locals, request }) => {
	await requireCodeAgents(locals);
	const run = reviewTester();
	if (!run) error(501, "The standard-case test is not available here.");
	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, "Send { decisionModelId }.");
	return json(await testReviewer(run, parsed.data.decisionModelId, locals.token));
};
