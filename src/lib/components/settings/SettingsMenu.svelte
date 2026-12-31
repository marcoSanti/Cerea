<!--
	The grouped list of settings screens. On a phone it is a screen of its own, each row with its
	current value; from `lg` up the same list is the fixed menu on the left (`SettingsFrame`).
-->
<script lang="ts">
	import type { SettingsMenuGroup } from "#lib/settings/menu.ts";
	import LucideChevronRight from "~icons/lucide/chevron-right";

	interface Props {
		/** Names the list for a screen reader. */
		label: string;
		groups: SettingsMenuGroup[];
		/** The `key` of the screen that is open. */
		current: string | null;
	}

	let { label, groups, current }: Props = $props();
	const id = $props.id();
</script>

<nav aria-label={label} class="flex flex-col gap-5 lg:gap-4" data-testid="settings-menu">
	{#each groups as group, index (group.label)}
		<div>
			{#if group.label}
				<h2
					id="{id}-{index}"
					class="mb-1.5 px-1 text-xs font-semibold text-ink-muted lg:mb-0.5 lg:px-2.5"
				>
					{group.label}
				</h2>
			{/if}
			<ul
				aria-labelledby={group.label ? `${id}-${index}` : undefined}
				class="flex flex-col max-lg:divide-y max-lg:divide-line max-lg:overflow-hidden max-lg:rounded-lg max-lg:border max-lg:border-line max-lg:bg-surface"
			>
				{#each group.topics as topic (topic.key)}
					{@const on = topic.key === current}
					<li>
						<a
							href={topic.href}
							aria-current={on ? "page" : undefined}
							data-testid="settings-menu-{topic.key}"
							class="flex min-h-13 items-center gap-3 px-4 text-ink no-underline hover:bg-hover focus-visible:shadow-focus focus-visible:outline-hidden lg:min-h-8 lg:gap-2 lg:rounded-md lg:px-2.5 lg:text-sm {on
								? 'lg:bg-selected lg:font-medium'
								: ''}"
						>
							<topic.icon class="size-5 shrink-0 text-ink-muted lg:size-4" />
							<span class="min-w-0 flex-1 break-words max-lg:py-2 lg:py-1">{topic.label}</span>
							{#if topic.value}
								<span
									class="max-w-[45%] shrink-0 truncate text-sm font-normal text-ink-muted lg:max-w-[40%] lg:text-xs"
									data-testid="settings-menu-{topic.key}-value">{topic.value}</span
								>
							{/if}
							<LucideChevronRight class="-mr-1 size-4 shrink-0 text-ink-faint lg:hidden" />
						</a>
					</li>
				{/each}
			</ul>
		</div>
	{/each}
</nav>
