<!--
	One of a settings screen's items (a model, a knowledge base) in a `ROWS` list: its name, one
	short line, and a state only when there is something to know. The rest is on the item's own
	screen, which the row opens.
-->
<script lang="ts" module>
	/** The list around the rows. */
	export const ROWS =
		"flex flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface";
</script>

<script lang="ts">
	import LucideChevronRight from "~icons/lucide/chevron-right";

	interface Props {
		title: string;
		detail?: string | null;
		state?: { label: string; tone?: "bad" | "accent" } | null;
		logoUrl?: string | null;
		testid?: string;
		onclick: () => void;
	}

	let { title, detail, state, logoUrl, testid, onclick }: Props = $props();

	const TONES = { bad: "text-danger", accent: "font-medium text-accent" };
</script>

<li>
	<button
		type="button"
		{onclick}
		data-testid={testid}
		class="flex min-h-13 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-hover focus-visible:shadow-focus focus-visible:outline-hidden"
	>
		{#if logoUrl}<img src={logoUrl} alt="" class="size-5 shrink-0 rounded-sm" />{/if}
		<span class="min-w-0 flex-1">
			<span class="block truncate text-ink">{title}</span>
			{#if detail}<span class="block truncate text-sm text-ink-muted">{detail}</span>{/if}
		</span>
		{#if state}
			<span class="shrink-0 text-sm {state.tone ? TONES[state.tone] : 'text-ink-muted'}"
				>{state.label}</span
			>
		{/if}
		<LucideChevronRight class="-mr-1 size-4 shrink-0 text-ink-faint" />
	</button>
</li>
