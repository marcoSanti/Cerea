<!--
	Under a call that replaced a file in a folder shared from the user's computer: what was replaced,
	and Undo, which the computer carries out (no model, no reply running). Only on the chat's own
	page, which only its owner opens.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { page } from "$app/state";
	import { base } from "#lib/utils/base.ts";
	import { undoneChanges } from "#lib/stores/undoneChanges.svelte.ts";
	import type { FileUndo } from "#lib/types/Tool.ts";

	interface Props {
		undo: FileUndo;
	}
	let { undo }: Props = $props();

	const FAILURES = {
		offline: m["chat.file_undo.offline"],
		changed: m["chat.file_undo.changed"],
		gone: m["chat.file_undo.gone"],
		folder: m["chat.file_undo.folder"],
		missing: m["chat.file_undo.missing"],
		failed: m["chat.file_undo.failed"],
	} as const;

	const conversationId = $derived(
		page.route.id === "/conversation/[id]" ? page.params.id : undefined
	);
	const done = $derived(
		undoneChanges.has(undo.id) ||
			((page.data as { undoneChanges?: string[] } | undefined)?.undoneChanges ?? []).includes(
				undo.id
			)
	);
	const name = $derived(undo.path.split(/[\\/]/).filter(Boolean).at(-1) ?? undo.path);

	let busy = $state(false);
	let failure = $state<keyof typeof FAILURES>();

	async function press() {
		busy = true;
		failure = undefined;
		try {
			const res = await fetch(`${base}/conversation/${conversationId}/undo-change`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ id: undo.id }),
			});
			const body = (await res.json().catch(() => null)) as {
				ok?: boolean;
				reason?: string;
			} | null;
			if (body?.ok) undoneChanges.add(undo.id);
			else {
				const reason = body?.reason;
				failure = reason && reason in FAILURES ? (reason as keyof typeof FAILURES) : "failed";
			}
		} catch {
			// The server itself did not answer.
			failure = "failed";
		} finally {
			busy = false;
		}
	}
</script>

{#if conversationId}
	<div
		data-testid="file-undo"
		data-exclude-from-copy
		class="mt-1 flex max-w-full min-w-0 flex-wrap items-baseline gap-x-2 text-sm text-ink-faint"
	>
		{#if done}
			<span role="status">{m["chat.file_undo.done"]()}</span>
		{:else}
			<span class="max-w-full min-w-0 truncate" title={undo.path}>
				{m["chat.file_undo.replaced"]({ name })}
			</span>
			{#if failure !== "gone"}
				<button
					type="button"
					class="shrink-0 cursor-pointer font-medium text-accent hover:underline disabled:cursor-default disabled:opacity-50"
					title={undo.path}
					disabled={busy}
					onclick={press}
				>
					{m["chat.file_undo.button"]()}
				</button>
			{/if}
			{#if failure}
				<span class="min-w-0 break-words text-warn" role="alert">{FAILURES[failure]()}</span>
			{/if}
		{/if}
	</div>
{/if}
