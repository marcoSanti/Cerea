<!-- The calm card settings rows sit in, with hairlines between them, and an optional heading above. -->
<script lang="ts">
	import type { Snippet } from "svelte";

	interface Props {
		title?: string;
		/** One short line under the heading. */
		note?: string;
		testid?: string;
		children: Snippet;
	}

	let { title, note, testid, children }: Props = $props();
	const id = $props.id();
</script>

<section aria-labelledby={title ? id : undefined} data-testid={testid}>
	{#if title}
		<h2 {id} class="text-md font-semibold text-ink">{title}</h2>
		{#if note}<p class="mt-0.5 text-sm text-ink-muted">{note}</p>{/if}
	{/if}
	<div
		class="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface {title
			? 'mt-3'
			: ''}"
	>
		{@render children()}
	</div>
</section>
