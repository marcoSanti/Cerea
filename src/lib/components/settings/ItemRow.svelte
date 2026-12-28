<!--
	One of a screen's items (a model, a knowledge base, a connector, a project) in a `ROWS` list:
	its name, one short line, and a state only when there is something to know. The rest is on the
	item's own screen, which the row opens.

	`facts` is a second, quieter line for the lists where the name and the line are not enough; a
	`problem` comes first in it and is the only thing there with a colour. `end` is a control of the
	row's own, a switch, and works without opening the row.
-->
<script lang="ts" module>
	/** The list around the rows. */
	export const ROWS =
		"flex flex-col divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface";

	export interface RowProblem {
		label: string;
		tone: "bad" | "warn";
		testid?: string;
	}
	export type RowFacts = (string | null | undefined | false)[];
</script>

<script lang="ts">
	import type { Snippet } from "svelte";
	import LucideChevronRight from "~icons/lucide/chevron-right";

	type Icon = typeof LucideChevronRight;

	interface Props {
		title: string;
		detail?: string | null;
		facts?: RowFacts;
		problem?: RowProblem | null;
		/** Why the row's own control was refused. */
		error?: string | null;
		state?: { label: string; tone?: "bad" | "accent" } | null;
		logoUrl?: string | null;
		icon?: Icon;
		/** Before the name: a checkbox while selecting. */
		start?: Snippet;
		end?: Snippet;
		testid?: string;
		/** Opens an address; without one the row is a button. */
		href?: string;
		onclick?: (event: MouseEvent) => void;
	}

	let {
		title,
		detail,
		facts = [],
		problem,
		error,
		state,
		logoUrl,
		icon: Glyph,
		start,
		end,
		testid,
		href,
		onclick,
	}: Props = $props();

	const TONES = { bad: "text-danger", warn: "text-warn", accent: "font-medium text-accent" };
	const quiet = $derived(facts.filter(Boolean).join(" · "));

	/** The name's `::after` covers the row, so all of it opens; `start` and `end` lie above it. */
	const OPENS =
		"line-clamp-2 text-left break-words text-ink no-underline after:absolute after:inset-0 focus-visible:outline-hidden focus-visible:after:shadow-focus";
</script>

<li
	class="relative flex min-h-13 items-center gap-3 px-4 py-2.5 hover:bg-hover"
	data-testid={testid}
>
	{#if start}<div class="relative z-1 flex shrink-0">{@render start()}</div>{/if}
	{#if logoUrl}
		<img src={logoUrl} alt="" class="size-5 shrink-0 rounded-sm" />
	{:else if Glyph}
		<Glyph class="size-5 shrink-0 text-ink-faint" />
	{/if}
	<div class="min-w-0 flex-1">
		{#if href}
			<a {href} {onclick} class={OPENS} data-testid="row-name">{title}</a>
		{:else}
			<button type="button" {onclick} class={OPENS} data-testid="row-name">{title}</button>
		{/if}
		{#if detail}
			<p class="truncate text-sm text-ink-muted" data-testid="row-detail">{detail}</p>
		{/if}
		{#if problem || quiet}
			<p class="text-xs break-words text-ink-faint" data-testid="row-facts">
				{#if problem}<span class={TONES[problem.tone]} data-testid={problem.testid}
						>{problem.label}</span
					>{quiet ? ` · ${quiet}` : ""}{:else}{quiet}{/if}
			</p>
		{/if}
		{#if error}
			<p class="text-xs break-words text-danger" role="alert" data-testid="row-error">{error}</p>
		{/if}
	</div>
	{#if state}
		<span class="shrink-0 text-sm {state.tone ? TONES[state.tone] : 'text-ink-muted'}"
			>{state.label}</span
		>
	{/if}
	{#if end}
		<!-- As large as a finger, so that a near miss does not open the row. -->
		<div class="relative z-1 -my-2.5 -mr-4 flex min-h-13 shrink-0 items-center py-2.5 pr-4 pl-3">
			{@render end()}
		</div>
	{:else}
		<LucideChevronRight class="-mr-1 size-4 shrink-0 text-ink-faint" />
	{/if}
</li>
