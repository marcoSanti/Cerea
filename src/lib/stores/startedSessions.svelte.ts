/**
 * The agent sessions that the chats about to be deleted started, for the delete dialogs: what
 * the user is shown, what they chose, and what this page forgets once the chats are gone. The
 * server does the deleting.
 */
import type { StartedAgentItem } from "#lib/api/v3/agentSessions.ts";
import { listStartedAgents } from "#lib/codeApi.ts";
import { markAgentSessionRemoved } from "#lib/stores/agentSessionRemovals.svelte.ts";
import { forgetTranscript, transcriptKey } from "#lib/stores/agentTranscriptCache.ts";
import { chatsChanged } from "#lib/stores/codeSessionChats.svelte.ts";
import {
	codeTreeCache,
	dropCachedAgent,
	loadDeviceTree,
} from "#lib/stores/codeTreeCache.svelte.ts";

export type StartedScope = { conversationIds: string[] } | { projectId: string } | { all: true };

export interface SessionsDecision {
	/** What to send as `agents`; absent when the dialog had nothing to ask. */
	agents?: "delete" | "keep";
	/**
	 * Call once the chats are deleted: their sessions leave the lists, or become standalone.
	 * `conversationIds` when only some of the chats asked about were deleted.
	 */
	deleted: (conversationIds?: string[]) => void;
}

/** A dialog with nothing to say about sessions. */
export const NO_SESSIONS: SessionsDecision = { deleted: () => {} };

/** The most chats one request asks about. */
const CHUNK = 100;
/** The server gives the computers about 8 s: past this the dialog stops waiting. */
export const STARTED_TIMEOUT_MS = 12_000;

export class StartedSessions {
	status = $state<"loading" | "ready" | "failed">("ready");
	#items = $state.raw<StartedAgentItem[]>([]);
	/** The one checkbox, unticked at first: the sessions go with the chats. */
	keep = $state(false);
	#abort = new AbortController();

	/** `enabled`: the user has coding agents. Without them nothing is asked. */
	constructor(scope: StartedScope, enabled: boolean) {
		if (!enabled || ("conversationIds" in scope && !scope.conversationIds.length)) return;
		this.status = "loading";
		void this.#load(scope);
	}

	get loading() {
		return this.status === "loading";
	}
	get items() {
		return this.#items;
	}

	/** The choice as it stands. A check that failed asks too: there may be sessions. */
	decision(): SessionsDecision {
		const items = this.#items;
		const failed = this.status === "failed";
		if (!failed && !items.length) return NO_SESSIONS;
		const agents = this.keep ? "keep" : "delete";
		return {
			agents,
			deleted: (conversationIds) => {
				const gone =
					agents === "delete"
						? items.filter((item) => conversationIds?.includes(item.conversationId) ?? true)
						: [];
				for (const item of gone) {
					forgetTranscript(transcriptKey(item.computerId, item.agentId));
					dropCachedAgent(item.computerId, item.agentId);
					markAgentSessionRemoved(item.computerId, item.agentId, "deleted");
				}
				// The trees are redrawn from the computers, which no longer list a queued session.
				const computers =
					failed && agents === "delete"
						? Object.keys(codeTreeCache.trees)
						: new Set(gone.map((item) => item.computerId));
				for (const computerId of computers) void loadDeviceTree(computerId, { force: true });
				chatsChanged();
			},
		};
	}

	async #load(scope: StartedScope) {
		const scopes: StartedScope[] = [];
		if (!("conversationIds" in scope)) scopes.push(scope);
		else {
			for (let i = 0; i < scope.conversationIds.length; i += CHUNK) {
				scopes.push({ conversationIds: scope.conversationIds.slice(i, i + CHUNK) });
			}
		}
		const timer = setTimeout(() => this.#abort.abort(), STARTED_TIMEOUT_MS);
		try {
			const pages = await Promise.all(
				scopes.map((part) => listStartedAgents(part, this.#abort.signal))
			);
			this.#items = pages.flat();
			this.status = "ready";
		} catch (err) {
			console.error(err);
			this.status = "failed";
		} finally {
			clearTimeout(timer);
		}
	}

	/** The dialog is gone: a check still out is of no use. */
	destroy() {
		this.#abort.abort();
	}
}
