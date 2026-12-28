<!--
	The one confirmation for deleting several chats or projects at once. The
	caller does the work (`ondelete` gets the checkbox's state); this shows
	that it is running and closes when it is done.
-->
<script lang="ts">
	import { DANGER_SOLID, SECONDARY } from "#lib/components/overlay/styles.ts";
	import { m } from "#lib/paraglide/messages.js";
	import Modal from "#lib/components/Modal.svelte";
	import { onDestroy, untrack } from "svelte";
	import { page } from "$app/state";
	import StartedSessionsChoice from "#lib/components/StartedSessionsChoice.svelte";
	import {
		NO_SESSIONS,
		StartedSessions,
		type SessionsDecision,
	} from "#lib/stores/startedSessions.svelte.ts";

	interface Props {
		title: string;
		body: string;
		/** An optional checkbox (projects: keep their chats). */
		checkbox?: string;
		/** Chats only: those being deleted, to ask about the agent sessions they started. */
		conversationIds?: string[];
		/**
		 * Projects only: those being deleted, to ask about the agent sessions their chats
		 * started. A ticked checkbox keeps the chats, and so their sessions.
		 */
		projectIds?: string[];
		onclose: () => void;
		ondelete: (checked: boolean, sessions: SessionsDecision) => Promise<void>;
	}

	let { title, body, checkbox, conversationIds, projectIds, onclose, ondelete }: Props = $props();

	let checked = $state(false);
	let busy = $state(false);

	// Asked once, about what the dialog was opened on.
	const sessions = untrack(
		() =>
			new StartedSessions(
				projectIds
					? { projectIds: [...projectIds] }
					: { conversationIds: [...(conversationIds ?? [])] },
				page.data.codeAgentsEnabled === true
			)
	);
	let checking = $state(sessions.loading);
	// Kept chats keep their sessions: nothing to wait for or to ask.
	const keepsChats = $derived(projectIds !== undefined && checked);
	const waiting = $derived(!keepsChats && checking);
	onDestroy(() => sessions.destroy());

	function close() {
		if (!busy) onclose();
	}

	async function confirm() {
		if (busy || waiting) return;
		busy = true;
		try {
			await ondelete(checked, keepsChats ? NO_SESSIONS : sessions.decision());
		} finally {
			busy = false;
			onclose();
		}
	}
</script>

<Modal onclose={close} width="w-[90dvh] md:w-[480px]" labelledBy="bulk-delete-title">
	<div class="flex w-full flex-col gap-4 p-6">
		<h2 id="bulk-delete-title" class="text-md font-semibold text-ink">{title}</h2>
		<p class="text-sm text-ink-muted">{body}</p>
		{#if checkbox}
			<label class="flex items-center gap-2 text-sm text-ink">
				<input type="checkbox" bind:checked disabled={busy} />
				{checkbox}
			</label>
		{/if}
		{#if conversationIds || (projectIds && !keepsChats)}
			<StartedSessionsChoice
				{sessions}
				kind={!projectIds ? "chats" : projectIds.length > 1 ? "projects" : "project"}
				bind:pending={checking}
				{busy}
			/>
		{/if}
		<div class="flex items-center justify-end gap-2">
			<button type="button" disabled={busy} class={SECONDARY} onclick={close}>
				{m["app.cancel"]()}
			</button>
			<button type="button" disabled={busy || waiting} class={DANGER_SOLID} onclick={confirm}>
				{busy ? m["projects.delete.busy"]() : m["app.delete"]()}
			</button>
		</div>
	</div>
</Modal>
