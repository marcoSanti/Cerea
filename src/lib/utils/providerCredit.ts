/**
 * Whether a failed turn's message is an upstream provider saying the account
 * behind the model is out of credit, or that it refused the key. Both leave the
 * user stuck with Retry alone, so the turn's card offers another model instead.
 *
 * Conservative on purpose: a message must carry a billing phrase ("insufficient
 * balance", "credit balance is too low", "exceeded your current quota"...) with
 * no status or one of 400/401/402/403/429. A rate limit ("rate limit reached",
 * "too many requests") is not billing and is left alone, as is the gateway's own
 * allowance refusal ("Quota exceeded. user limit of..."), which changing the
 * model does not lift and which has its own wording.
 */
export type ProviderRefusal = { kind: "credit" } | { kind: "key" };

const BILLING =
	/insufficient[\s_-]*(?:balance|funds|credits?|quota)|out of (?:credits?|funds)|(?:credit|account) balance is too low|no (?:remaining )?credits?|exceeded your current quota|payment required|billing (?:hard )?limit|(?:add|purchase) (?:more )?credits|top up|run out of credits?|insufficient_quota/i;

const KEY =
	/invalid[\s_-]*api[\s_-]*key|incorrect api key|api key (?:is )?(?:invalid|not valid|expired|revoked)|invalid x-api-key|authentication[\s_-]*error|unauthorized|invalid (?:authentication|bearer|token)|permission[\s_-]*denied/i;

const GATEWAY_ALLOWANCE = /^(?:\d{3}\s+)?Quota exceeded\./i;

export function parseProviderRefusal(message: string | null | undefined): ProviderRefusal | null {
	if (!message) return null;
	if (GATEWAY_ALLOWANCE.test(message.trim())) return null;
	const status = /^\s*(\d{3})\b/.exec(message)?.[1];
	if (status && !["400", "401", "402", "403", "429"].includes(status)) return null;
	if (BILLING.test(message)) return { kind: "credit" };
	// A bad key is a refusal only where the status says so (or says nothing).
	if ((!status || status === "401" || status === "403") && KEY.test(message))
		return { kind: "key" };
	return null;
}

import type { PickerModel } from "#lib/utils/modelEffortPicker.ts";

/** What the card needs to offer another model: the composer picker's own data, and where a pick goes. */
export interface ProviderRecovery {
	/** The model the chat runs on, as the user knows it. */
	modelName: string;
	models: PickerModel[];
	currentId: string;
	recentIds: string[];
	/** Switch the chat to this model and run the failed turn again with it. */
	onpick: (modelId: string) => void;
	/** The full searchable picker, for a catalogue longer than the short list. */
	onmore: () => void;
}
