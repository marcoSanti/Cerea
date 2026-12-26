<!--
	In a delete dialog, the agent sessions that the chats started. They are deleted with the chats
	unless the one checkbox is ticked, which it is at first when they could not be checked. Nothing
	at all when there are none.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { delayedLoading } from "#lib/utils/delayedLoading.svelte.ts";
	import type { StartedAgentItem } from "#lib/api/v3/agentSessions.ts";
	import type { StartedSessions } from "#lib/stores/startedSessions.svelte.ts";

	interface Props {
		sessions: StartedSessions;
		/** What is being deleted, for the wording. */
		kind: "chat" | "chats" | "project" | "projects" | "all";
		/** True while the answer is not on screen yet: the dialog's Delete waits. */
		pending?: boolean;
		busy?: boolean;
	}

	let { sessions, kind, pending = $bindable(false), busy = false }: Props = $props();

	const wait = delayedLoading(() => sessions.loading);
	$effect(() => {
		pending = sessions.loading || wait.visible;
	});

	const WORDS = {
		chat: {
			intro: m["app.started_sessions.intro_chat"],
			unchecked: m["app.started_sessions.unchecked_chat"],
		},
		chats: {
			intro: m["app.started_sessions.intro_chats"],
			unchecked: m["app.started_sessions.unchecked_chats"],
		},
		project: {
			intro: m["app.started_sessions.intro_project"],
			unchecked: m["app.started_sessions.unchecked_project"],
		},
		projects: {
			intro: m["app.started_sessions.intro_projects"],
			unchecked: m["app.started_sessions.unchecked_projects"],
		},
		all: {
			intro: m["app.started_sessions.intro_all"],
			unchecked: m["app.started_sessions.unchecked_all"],
		},
	};
	let words = $derived(WORDS[kind]);
	let items = $derived(sessions.items);
	let failed = $derived(sessions.status === "failed");
	const name = (item: StartedAgentItem) => item.title || m["app.started_sessions.untitled"]();

	function notes(item: StartedAgentItem): string[] {
		return [
			item.state === "waiting_approval"
				? m["chat.agent_session.state_needs_you"]()
				: item.state === "running"
					? m["chat.agent_session.state_working"]()
					: "",
			item.computerOffline && !sessions.keep ? m["app.started_sessions.offline"]() : "",
			item.usedByAnotherConversation ? m["app.started_sessions.shared"]() : "",
		].filter(Boolean);
	}
</script>

{#if wait.visible}
	<p role="status" class="text-sm text-ink-muted">{m["app.started_sessions.checking"]()}</p>
{:else if failed || (sessions.status === "ready" && items.length)}
	<div class="flex flex-col gap-2 text-sm" data-testid="started-sessions">
		{#if failed}
			<p class="text-ink-muted" data-testid="started-sessions-unchecked">{words.unchecked()}</p>
		{:else}
			<p class="text-ink">{words.intro({ count: items.length })}</p>
			<ul
				class="scrollbar-custom flex max-h-60 flex-col gap-1.5 overflow-y-auto rounded-lg border border-line px-3 py-2"
				data-testid="started-sessions-list"
			>
				{#each items as item (`${item.computerId}:${item.agentId}`)}
					<li class="min-w-0">
						<span class="block truncate text-ink" title={name(item)}>{name(item)}</span>
						<span class="block text-xs text-ink-muted">
							{[
								`${item.computer}${item.workspace ? ` › ${item.workspace}` : ""}`,
								...notes(item),
							].join(" · ")}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
		<label class="flex items-start gap-2 text-ink">
			<input type="checkbox" class="mt-1" bind:checked={sessions.keep} disabled={busy} />
			{m["app.started_sessions.keep"]({ count: failed ? 2 : items.length })}
		</label>
		{#if !sessions.keep}
			<p class="text-xs text-ink-muted">{m["app.started_sessions.note"]()}</p>
		{/if}
	</div>
{/if}
