<!--
	The tool calls a code run made through its `tools` module (ADR 0141), under the run's card.

	Calls that went well are folded into one line, so a loop of forty calls does not bury the answer.
	A call that failed, was declined or refused, or has not finished yet is always shown: it is what
	the person has to look at. A call waiting on an approval card shows as unfinished, next to the card.
-->
<script lang="ts">
	import { m } from "$lib/paraglide/messages";
	import type { MessageToolUpdate } from "$lib/types/MessageUpdate";
	import { isMessageToolResultUpdate } from "$lib/utils/messageUpdates";
	import LucideChevronRight from "~icons/lucide/chevron-right";
	import ToolUpdate from "./ToolUpdate.svelte";

	interface NestedCall {
		uuid: string;
		updates: MessageToolUpdate[];
	}

	interface Props {
		calls: NestedCall[];
		loading?: boolean;
	}

	let { calls, loading = false }: Props = $props();
	let isOpen = $state(false);

	// Folded only once it has a result: no result yet means running or waiting, and an error is no result.
	const succeeded = $derived(calls.filter((c) => c.updates.some(isMessageToolResultUpdate)));
	const attention = $derived(calls.filter((c) => !c.updates.some(isMessageToolResultUpdate)));
</script>

{#if calls.length > 0}
	<div class="mt-1 flex max-w-full flex-col items-start" data-testid="nested-tool-calls">
		{#if succeeded.length > 0}
			<button
				type="button"
				class="group/header flex max-w-full cursor-pointer items-center gap-1 text-left whitespace-nowrap focus:outline-hidden"
				onclick={() => (isOpen = !isOpen)}
				aria-expanded={isOpen}
				aria-label={isOpen ? m["chat.tool_calls.collapse"]() : m["chat.tool_calls.expand"]()}
			>
				<span
					class="shrink-0 text-sm font-medium transition-colors group-hover/header:text-gray-600 dark:group-hover/header:text-gray-300 {isOpen
						? 'text-ink-muted'
						: 'text-ink-faint'}"
				>
					{m["chat.code_mode.calls"]({ count: succeeded.length })}
				</span>
				<LucideChevronRight
					class="size-3.5 shrink-0 transition-all duration-200 {isOpen
						? 'rotate-90 text-ink-muted'
						: 'text-ink-faint'}"
				/>
			</button>
			{#if isOpen}
				<div class="mt-1 w-full">
					{#each succeeded as call (call.uuid)}
						<ToolUpdate tool={call.updates} loading={false} showApp={false} />
					{/each}
				</div>
			{/if}
		{/if}
		{#if attention.length > 0}
			<div class="mt-1 w-full" data-testid="nested-tool-calls-attention">
				{#each attention as call (call.uuid)}
					<ToolUpdate tool={call.updates} {loading} showApp={false} />
				{/each}
			</div>
		{/if}
	</div>
{/if}
