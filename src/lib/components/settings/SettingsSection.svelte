<!--
	One section of a settings group: flat, with an optional title and
	description. The group draws the card and the dividers between sections.
	Part of the settings-page pattern; see `SettingsShell`.
-->
<script lang="ts">
	import type { Snippet } from "svelte";
	import * as s from "#lib/components/overlay/styles.ts";

	interface Props {
		/** Anchor id, for the shell's index. */
		id?: string;
		title?: string;
		/** One short line under the title. */
		description?: string;
		/** Beside the title, on the right (a link, say). */
		actions?: Snippet;
		/** Rendered as the section's `data-testid`. */
		testid?: string;
		children: Snippet;
	}

	let { id, title, description, actions, children, testid }: Props = $props();
</script>

<section {id} class="scroll-mt-2 p-4 outline-none" data-testid={testid}>
	{#if title}
		<div class="flex flex-wrap items-center justify-between gap-2 {description ? 'mb-1' : 'mb-3'}">
			<h3 class="{s.SECTION_TITLE} mb-0">{title}</h3>
			{#if actions}{@render actions()}{/if}
		</div>
		{#if description}<p class="mb-3 text-xs text-ink-muted">{description}</p>{/if}
	{/if}
	{@render children()}
</section>
