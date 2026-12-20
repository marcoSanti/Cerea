<!--
	The one confirmation for deleting several chats or projects at once. The
	caller does the work (`ondelete` gets the checkbox's state); this shows
	that it is running and closes when it is done.
-->
<script lang="ts">
	import { DANGER_SOLID, SECONDARY } from "#lib/components/overlay/styles.ts";
	import { m } from "#lib/paraglide/messages.js";
	import Modal from "#lib/components/Modal.svelte";

	interface Props {
		title: string;
		body: string;
		/** An optional checkbox (projects: keep their chats). */
		checkbox?: string;
		onclose: () => void;
		ondelete: (checked: boolean) => Promise<void>;
	}

	let { title, body, checkbox, onclose, ondelete }: Props = $props();

	let checked = $state(false);
	let busy = $state(false);

	function close() {
		if (!busy) onclose();
	}

	async function confirm() {
		busy = true;
		try {
			await ondelete(checked);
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
		<div class="flex items-center justify-end gap-2">
			<button type="button" disabled={busy} class={SECONDARY} onclick={close}>
				{m["app.cancel"]()}
			</button>
			<button type="button" disabled={busy} class={DANGER_SOLID} onclick={confirm}>
				{busy ? m["projects.delete.busy"]() : m["app.delete"]()}
			</button>
		</div>
	</div>
</Modal>
