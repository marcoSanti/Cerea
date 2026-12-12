<!--
	A heading with the sections that belong under it, in one calm card with hairline dividers, and an optional
	one-line note. Part of the settings-page pattern; see `SettingsShell`.
-->
<script lang="ts">
	import type { Snippet } from "svelte";

	interface Props {
		/** Anchor id, for the shell's index. */
		id: string;
		title: string;
		/** One short line under the heading. */
		note?: string;
		children: Snippet;
	}

	let { id, title, note, children }: Props = $props();
</script>

<section {id} aria-labelledby="{id}-title" class="scroll-mt-2 outline-none">
	<h2 id="{id}-title" class="text-md font-semibold text-ink">{title}</h2>
	{#if note}<p class="mt-0.5 text-xs text-ink-muted">{note}</p>{/if}
	<div class="mt-3 flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
		{@render children()}
	</div>
</section>
