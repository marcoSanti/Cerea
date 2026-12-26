/** What the audit trail says about prompts sent to a coding-agent session. */
import { ObjectId } from "mongodb";
import type { ownerFilterValue } from "#lib/server/identity/personKey.ts";

/** The `agent.send` outcomes after which the computer may have run the prompt. */
export const PROMPT_MAY_HAVE_RUN = ["ok", "unanswered:prompt"];

/**
 * The `codeAudit` rows of the prompts a session may have run. `since`: when the session now under
 * this id was created (`createdAt`), so that an earlier one under a reused id does not count.
 */
export function promptRows(
	owner: Awaited<ReturnType<typeof ownerFilterValue>>,
	deviceId: string,
	sessionId: string,
	since: Date | undefined
) {
	return {
		userId: owner,
		deviceId: new ObjectId(deviceId),
		sessionId,
		action: "agent.send",
		outcome: { $in: PROMPT_MAY_HAVE_RUN },
		...(since ? { at: { $gte: since } } : {}),
	};
}
