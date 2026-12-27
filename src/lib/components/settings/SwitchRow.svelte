<!-- One switch in a settings card: the whole row turns it, and turning it saves it. -->
<script lang="ts">
	import type { Snippet } from "svelte";
	import Switch from "#lib/components/Switch.svelte";

	interface Props {
		name: string;
		label: string;
		/** One or two short lines. */
		description?: string | Snippet;
		checked: boolean;
		disabled?: boolean;
		testid?: string;
		onchange: (on: boolean) => void;
	}

	let { name, label, description, checked, disabled = false, testid, onchange }: Props = $props();
	const id = $props.id();
</script>

<label
	class="flex items-center justify-between gap-4 p-4 {disabled
		? 'cursor-not-allowed'
		: 'cursor-pointer'}"
>
	<span class="min-w-0">
		<span class="block text-sm font-medium text-ink">{label}</span>
		{#if description}
			<span id="{id}-about" class="mt-0.5 block text-xs text-ink-muted">
				{#if typeof description === "string"}{description}{:else}{@render description()}{/if}
			</span>
		{/if}
	</span>
	<Switch
		{name}
		{label}
		{disabled}
		{testid}
		describedby={description ? `${id}-about` : undefined}
		bind:checked={() => checked, onchange}
	/>
</label>
