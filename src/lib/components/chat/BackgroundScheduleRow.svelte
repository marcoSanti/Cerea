<!--
	One of the chat's schedules in the "Background work" section: its state and when it runs next,
	and Open (the schedules page, where it is changed or stopped).
-->
<script lang="ts">
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { formatDateTime } from "#lib/i18n/format.ts";
	import type { ScheduleView } from "#lib/types/Schedule.ts";
	import * as s from "#lib/components/overlay/styles.ts";
	import TypeTile from "#lib/components/artifacts/TypeTile.svelte";
	import LucideCalendarClock from "~icons/lucide/calendar-clock";
	import LucideExternalLink from "~icons/lucide/external-link";

	let { schedule }: { schedule: ScheduleView } = $props();

	let paused = $derived(!schedule.enabled);
	let next = $derived.by(() => {
		if (!schedule.enabled || !schedule.nextRunAt) return null;
		const date = new Date(schedule.nextRunAt);
		if (Number.isNaN(date.getTime())) return null;
		return formatDateTime(date, {
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		});
	});
</script>

<li
	class="flex items-center gap-2.5 rounded-lg border border-line bg-surface px-2 py-1.5 text-xs"
	data-testid="background-schedule-row"
	data-state={paused ? "paused" : "scheduled"}
>
	<TypeTile icon={LucideCalendarClock} tag={m["chat.background.tag_schedule"]()} />
	<span class="min-w-0 flex-1">
		<span class="block truncate font-medium text-ink" title={schedule.name}>{schedule.name}</span>
		<span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ink-muted">
			<span
				class="{s.PILL} {paused ? s.PILL_TONES.neutral : s.PILL_TONES.busy}"
				role="status"
				data-testid="background-schedule-state"
			>
				{paused ? m["chat.background.state_paused"]() : m["chat.background.state_scheduled"]()}
			</span>
			{#if next}
				<span>{m["chat.background.next_run"]({ when: next })}</span>
			{/if}
		</span>
	</span>
	<a
		href="{base}/tools/schedules"
		class="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-accent hover:bg-accent-subtle"
		aria-label={m["chat.background.open_schedule_label"]({ title: schedule.name })}
		title={m["chat.background.open_schedule_label"]({ title: schedule.name })}
		data-testid="background-schedule-open"
	>
		<LucideExternalLink class="size-3.5" />
		{m["chat.background.open"]()}
	</a>
</li>
