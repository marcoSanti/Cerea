<!--
	One connector, as every list of Resources > Remote connectors and Local connectors draws it (built-in, the user's, on a
	computer): a row, or its own screen (`openConnector`).

	The row says what it is for, then in a quieter line the facts it is opened for: signed in, how
	many tools. Its switch works from the row. The screen has everything else: `pills`, and
	`children` for the actions, forms and details.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import type { Snippet } from "svelte";
	import { openConnector } from "#lib/settings/openConnector.svelte.ts";
	import ItemRow, { type RowFacts, type RowProblem } from "#lib/components/settings/ItemRow.svelte";
	import LucideLock from "~icons/lucide/lock";
	import LucidePlug from "~icons/lucide/plug";

	interface Props {
		id: string;
		name: string;
		/** Draw the connector's own screen instead of its row. */
		screen?: boolean;
		iconSrc?: string;
		description?: string;
		/** The quiet facts of the second line. */
		facts?: RowFacts;
		/** What stops it from working, before the facts. */
		problem?: RowProblem | null;
		/** Why its switch was refused. */
		error?: string | null;
		/** The status pills of the screen. */
		pills?: Snippet;
		/** The switch, with its own `name`. Absent: no switch. */
		toggle?: Snippet;
		/** Beside the switch on the screen. */
		toggleLabel?: string;
		/** Shown where the switch would be when there is none (a connector the administrator keeps on). */
		fixedLabel?: string;
		toggleTitle?: string;
		/** The screen's actions, forms and details. */
		children?: Snippet;
		testid?: string;
	}

	let {
		id,
		name,
		screen = false,
		iconSrc,
		description,
		facts = [],
		problem,
		error,
		pills,
		toggle,
		toggleLabel,
		fixedLabel,
		toggleTitle,
		children,
		testid = "connector-row",
	}: Props = $props();
</script>

{#snippet locked()}
	<span
		data-testid="card-locked"
		title={toggleTitle}
		class="flex shrink-0 items-center gap-1.5 text-xs text-ink-muted"
	>
		<LucideLock class="size-3" aria-hidden="true" />
		{fixedLabel}
	</span>
{/snippet}

{#if screen}
	<div class="flex flex-col gap-4" data-testid="connector-screen">
		{#if description}<p class="text-sm break-words text-ink-muted">{description}</p>{/if}
		{#if toggle || fixedLabel}
			<div
				class="flex min-h-13 items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-2.5"
				title={toggleTitle}
			>
				<span class="text-ink">{toggleLabel ?? m["mcp.card.toggle_label"]()}</span>
				{#if toggle}{@render toggle()}{:else}{@render locked()}{/if}
			</div>
		{/if}
		{#if error}<p class="text-xs text-danger" role="alert">{error}</p>{/if}
		{#if pills}<div class="flex flex-wrap items-center gap-2">{@render pills()}</div>{/if}
		<div>{@render children?.()}</div>
	</div>
{:else}
	<ItemRow
		title={name}
		detail={description}
		{facts}
		{problem}
		{error}
		logoUrl={iconSrc}
		icon={LucidePlug}
		{testid}
		onclick={() => openConnector.open(id)}
		end={toggle ?? (fixedLabel ? locked : undefined)}
	/>
{/if}
