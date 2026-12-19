/**
 * Auto for the chat's tools (ADR 0147): the administrator's choice of the chat's second option
 * (Allow or Auto), and what a review of one tool call says. The reviewer is the agents' decision-model
 * reviewer (ADR 0107), configured here by the administrator for the whole deployment.
 */

/** The chat's second option, as one deployment offers it. Never both. */
export type ChatSecondOption = "allow" | "auto";

export interface ChatToolAutoConfig {
	/** What the chat's second option is: Allow (every call runs) or Auto (a decision model reviews). */
	mode: ChatSecondOption;
	/** A gateway model of `kind: decision`; null while none is chosen. */
	decisionModelId: string | null;
	/** Allow at or above this probability (0.50 to 0.99). */
	threshold: number;
	/** The policy text inside the fixed frame; empty means the default. */
	instructions: string;
}

/** One writing tool call, as the reviewer is asked about it. */
export interface ToolReviewAsk {
	/** `server:tool` for a connector, the builtin's name otherwise. */
	tool: string;
	args: Record<string, unknown>;
}

/** What a review decided: let it run, or send it to the person as a card. Never a refusal. */
export type ToolReview = { allow: true; reason: string } | { allow: false; reason: string };

/** What a turn (and the sub-agents and tasks it starts) asks before a card opens. */
export interface ToolReviewer {
	review(ask: ToolReviewAsk, signal?: AbortSignal): Promise<ToolReview>;
}
