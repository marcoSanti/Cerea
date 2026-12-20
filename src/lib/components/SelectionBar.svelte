<!--
	The bar over a list while its rows are being selected: how many are
	selected, select all / clear, and the actions for them (a snippet). Used by
	the chats list and the projects list.
-->
<script lang="ts">
	import type { Snippet } from "svelte";
	import { m } from "#lib/paraglide/messages.js";
	import * as s from "#lib/components/overlay/styles.ts";

	interface Props {
		count: number;
		total: number;
		busy?: boolean;
		onall: () => void;
		onnone: () => void;
		oncancel: () => void;
		children: Snippet;
	}

	let { count, total, busy = false, onall, onnone, oncancel, children }: Props = $props();
</script>

<div
	class="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2"
	data-testid="selection-bar"
>
	<span class="mr-auto text-sm font-medium text-ink" role="status" aria-live="polite">
		{m["select.count"]({ count })}
	</span>
	{#if count < total}
		<button type="button" class={s.SECONDARY} disabled={busy} onclick={onall}>
			{m["select.all"]()}
		</button>
	{:else}
		<button type="button" class={s.SECONDARY} disabled={busy} onclick={onnone}>
			{m["select.none"]()}
		</button>
	{/if}
	{@render children()}
	<button type="button" class={s.SECONDARY} disabled={busy} onclick={oncancel}>
		{m["app.cancel"]()}
	</button>
</div>
