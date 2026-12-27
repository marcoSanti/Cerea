<!-- The long explanation of a setting, out of the way until the user asks for it. -->
<script lang="ts">
	import type { Snippet } from "svelte";
	import { m } from "#lib/paraglide/messages.js";
	import LucideChevronRight from "~icons/lucide/chevron-right";

	interface Props {
		/** What the summary says, when "Learn more" is not enough. */
		label?: string;
		testid?: string;
		children: Snippet;
	}

	let { label, testid, children }: Props = $props();
</script>

<details class="group w-full" data-testid={testid}>
	<summary
		class="flex min-h-8 w-fit cursor-pointer list-none items-center gap-1 rounded-md text-sm text-accent focus-visible:shadow-focus focus-visible:outline-hidden max-lg:min-h-11 [&::-webkit-details-marker]:hidden"
	>
		{label ?? m["settings.learn_more"]()}
		<LucideChevronRight class="size-4 transition-transform group-open:rotate-90" />
	</summary>
	<div class="mt-1 flex flex-col gap-2 text-sm text-ink-muted">{@render children()}</div>
</details>
