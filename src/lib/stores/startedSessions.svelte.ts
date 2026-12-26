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
/** Several projects are asked about one by one. */
export type DialogScope = StartedScope | { projectIds: string[] };

export interface SessionsDecision {
	/** What to send as `agents`; absent when the dialog had nothing to ask. */
	agents?: "delete" | "keep";
	/**
	 * Call once the chats are deleted: their sessions leave the lists, or become standalone.
	 * `ids` when only some of what was asked about was deleted: conversation ids, or project ids
	 * for several projects.
	 */
	deleted: (ids?: string[]) => void;
}

/** A dialog with nothing to say about sessions. */
export const NO_SESSIONS: SessionsDecision = { deleted: () => {} };

/** The most chats one request asks about. */
const CHUNK = 100;
/** The most projects asked about at the same time. */
const PROJECTS_AT_ONCE = 4;
/** The server gives the computers about 8 s: past this the dialog stops waiting. */
export const STARTED_TIMEOUT_MS = 12_000;

export class StartedSessions {
	status = $state<"loading" | "ready" | "failed">("ready");
	#items = $state.raw<StartedAgentItem[]>([]);
	/** The one checkbox, unticked at first: the sessions go with the chats. Ticked at first when
	 * the check failed: nothing is deleted that was not shown. */
	keep = $state(false);
	#abort = new AbortController();
	/** Which of several projects each conversation's sessions came with. */
	#projectOf = new Map<string, string>();

	/** `enabled`: the user has coding agents. Without them nothing is asked. */
	constructor(scope: DialogScope, enabled: boolean) {
		if (!enabled || ("conversationIds" in scope && !scope.conversationIds.length)) return;
		if ("projectIds" in scope && !scope.projectIds.length) return;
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
			deleted: (ids) => {
				const gone =
					agents === "delete"
						? items.filter(
								(item) =>
									ids?.includes(this.#projectOf.get(item.conversationId) ?? item.conversationId) ??
									true
							)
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

	async #load(scope: DialogScope) {
		const timer = setTimeout(() => this.#abort.abort(), STARTED_TIMEOUT_MS);
		try {
			this.#items =
				"projectIds" in scope
					? await this.#askProjects(scope.projectIds)
					: await this.#askScope(scope);
			this.status = "ready";
		} catch (err) {
			console.error(err);
			this.status = "failed";
			this.keep = true;
			// What is still out, or not asked yet, is of no use.
			this.#abort.abort();
		} finally {
			clearTimeout(timer);
		}
	}

	async #askScope(scope: StartedScope) {
		const scopes: StartedScope[] = [];
		if (!("conversationIds" in scope)) scopes.push(scope);
		else {
			for (let i = 0; i < scope.conversationIds.length; i += CHUNK) {
				scopes.push({ conversationIds: scope.conversationIds.slice(i, i + CHUNK) });
			}
		}
		const pages = await Promise.all(
			scopes.map((part) => listStartedAgents(part, this.#abort.signal))
		);
		return pages.flat();
	}

	async #askProjects(projectIds: string[]) {
		const pages: StartedAgentItem[][] = [];
		let next = 0;
		const worker = async () => {
			while (next < projectIds.length && !this.#abort.signal.aborted) {
				const index = next++;
				const projectId = projectIds[index];
				pages[index] = await listStartedAgents({ projectId }, this.#abort.signal);
				for (const item of pages[index]) this.#projectOf.set(item.conversationId, projectId);
			}
		};
		await Promise.all(Array.from({ length: PROJECTS_AT_ONCE }, worker));
		this.#abort.signal.throwIfAborted();
		return pages.flat();
	}

	/** The dialog is gone: a check still out is of no use. */
	destroy() {
		this.#abort.abort();
	}
}
