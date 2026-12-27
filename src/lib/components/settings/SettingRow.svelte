<!--
	One setting in a settings card: its name and a short line, and its control. The control is at
	the right from `sm` up and under the text on a phone; `stacked` keeps it under the text always
	(a text box, a list of choices).
-->
<script lang="ts">
	import type { Snippet } from "svelte";

	interface Props {
		label: string;
		/** An id on the label, for a control that names itself by it. */
		labelId?: string;
		/** The id of the control the label names. */
		for?: string;
		description?: string | Snippet;
		stacked?: boolean;
		testid?: string;
		/** The control. */
		children: Snippet;
		/** Under the row: a warning, or what the choice means now. */
		after?: Snippet;
	}

	let {
		label,
		labelId,
		for: forId,
		description,
		stacked = false,
		testid,
		children,
		after,
	}: Props = $props();
</script>

<div class="flex flex-col gap-2 p-4" data-testid={testid}>
	<div
		class="flex flex-col gap-2 {stacked ? '' : 'sm:flex-row sm:items-center sm:justify-between'}"
	>
		<div class="min-w-0">
			<svelte:element
				this={forId ? "label" : "div"}
				id={labelId}
				for={forId}
				class="block text-sm font-medium text-ink">{label}</svelte:element
			>
			{#if description}
				<div class="mt-0.5 text-xs text-ink-muted">
					{#if typeof description === "string"}{description}{:else}{@render description()}{/if}
				</div>
			{/if}
		</div>
		<div
			class={stacked
				? "flex flex-col gap-2"
				: "flex min-w-0 shrink-0 flex-col sm:w-64 sm:items-end"}
		>
			{@render children()}
		</div>
	</div>
	{@render after?.()}
</div>
