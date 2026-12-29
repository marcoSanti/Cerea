<!--
	One schedule's history: a row per occurrence the scheduler considered, fired
	or not — the same rows that are the audit record. Newest first, each with
	its status, why, and a link to the session a run reached.
-->
<script lang="ts">
	import { visibleInterval } from "#lib/utils/visibleInterval.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { onMount, untrack, type Snippet } from "svelte";
	import { base } from "#lib/utils/base.ts";
	import LucideClock from "~icons/lucide/clock";
	import { listScheduleRuns, type ScheduleRunView } from "#lib/codeApi.ts";
	import { formatWhenLong, RUN_STATUS_TONE } from "#lib/utils/scheduleFormat.ts";
	import { runStatusLabel } from "./scheduleLabels";
	import * as s from "#lib/components/overlay/styles.ts";

	interface Props {
		scheduleId: string;
		/** The schedule itself, above its runs. */
		children?: Snippet;
		/** Goes up when a run was started above: the runs are read again at once. */
		ran?: number;
	}

	let { scheduleId, children, ran = 0 }: Props = $props();

	let runs = $state<ScheduleRunView[]>([]);
	let loading = $state(true);
	let failure = $state<string | null>(null);

	async function load() {
		try {
			const answer = await listScheduleRuns(scheduleId);
			runs = answer.runs;
			failure = null;
		} catch (err) {
			failure = err instanceof Error ? err.message : m["code.schedule_history.could_not_load"]();
		} finally {
			loading = false;
		}
	}

	$effect(() => {
		void ran;
		untrack(() => void load());
	});

	onMount(() => {
		return visibleInterval(() => void load(), 10_000);
	});

	function sessionHref(run: ScheduleRunView): string | null {
		const ids = run.result?.ids;
		if (run.result?.type === "chat" && ids?.conversationId) {
			return `${base}/conversation/${ids.conversationId}`;
		}
		if (run.result?.type !== "agent-session" || !ids?.deviceId || !ids.sessionId) return null;
		return `${base}/code?device=${ids.deviceId}&ws=${ids.workspaceId}&agent=${ids.sessionId}`;
	}
</script>

<div class={s.EMBEDDED} data-testid="schedule-history">
	<div class={s.PANEL}>
		{#if children}<div class="mb-6">{@render children()}</div>{/if}

		{#if failure}
			<div class={s.ERROR} role="alert">{failure}</div>
		{:else if loading}
			<p class="text-sm text-ink-muted">{m["code.schedule_history.loading"]()}</p>
		{:else if runs.length === 0}
			<div class={s.EMPTY}>
				<LucideClock class={s.EMPTY_ICON} />
				<p class={s.EMPTY_TITLE}>{m["code.schedule_history.empty_title"]()}</p>
				<p class={s.EMPTY_DETAIL}>{m["code.schedule_history.empty_detail"]()}</p>
			</div>
		{:else}
			<h3 class={s.SECTION_TITLE}>{m["code.schedule_history.count"]({ count: runs.length })}</h3>
			<ul class="space-y-2" data-testid="run-list">
				{#each runs as run (run.id)}
					{@const href = sessionHref(run)}
					<li class="{s.card(false)} {s.CARD_BODY}" data-testid="run-row">
						<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
							<span class="{s.PILL} {s.PILL_TONES[RUN_STATUS_TONE[run.status]]}">
								{runStatusLabel(run.status)}
							</span>
							<span class="text-sm text-ink">{formatWhenLong(run.firedAt)}</span>
							{#if run.trigger === "manual"}
								<span class="text-xs text-ink-muted">{m["code.schedule_history.run_now"]()}</span>
							{:else if run.trigger === "again"}
								<span class="text-xs text-ink-muted" data-testid="extra-check"
									>{m["code.schedule_history.extra_check"]()}</span
								>
							{/if}
						</div>
						{#if run.detail}
							<p class="mt-1.5 text-xs break-words text-ink-muted">{run.detail}</p>
						{/if}
						{#if href}
							<a
								{href}
								class="mt-1.5 inline-block max-w-full truncate text-xs text-accent hover:underline"
							>
								{#if run.result?.type === "chat"}
									{run.result.label
										? m["code.schedule_history.open_chat_label"]({ label: run.result.label })
										: m["code.schedule_history.open_chat"]()}
								{:else}
									{run.result?.label
										? m["code.schedule_history.open_session_label"]({ label: run.result.label })
										: m["code.schedule_history.open_session"]()}
								{/if}
							</a>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</div>
