<!--
	Scheduled actions, one page for chats and agents (`/tools/schedules`): the list, the
	editor and one schedule's history, switched by the address — no query the
	list, `?new=1` the editor (`&device=&ws=&agent=` prefill it, which is what a
	session's "Schedule this…" sends), `?schedule=<id>` the history and
	`?schedule=<id>&edit=1` the editor on it. `?kind=chat|agent` filters the list
	(and fixes the kind a new schedule is made as); the sidebar's row passes the
	mode you came from, and All is the page's own default. The editor and a history are items
	of the screen (`offerItem`): the frame has their title and the way up. Like the rest of the
	app the address is the state, so back and reload land where you were.
	(`/code?view=schedules` redirects here.)

	A row of the list says when it runs, when next, where, and what needs a look;
	its switch works from the row. The schedule's own screen has the rest, the
	actions included, above its history. Nothing here talks to a machine; the
	server owns the rows and the executor does the work.
-->
<script lang="ts">
	import { visibleInterval } from "#lib/utils/visibleInterval.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { onMount } from "svelte";
	import { page } from "$app/state";
	import { base } from "#lib/utils/base.ts";
	import { afterNavigate, goto } from "$app/navigation";
	import { setScheduleAttention } from "#lib/stores/scheduleAttention.svelte.ts";
	import ScheduleCreatedBy from "./ScheduleCreatedBy.svelte";
	import LucideClock from "~icons/lucide/clock";
	import LucidePlus from "~icons/lucide/plus";
	import LucidePencil from "~icons/lucide/pencil";
	import LucideTrash2 from "~icons/lucide/trash-2";
	import LucidePlay from "~icons/lucide/play";
	import LucideTriangleAlert from "~icons/lucide/triangle-alert";
	import {
		deleteSchedule,
		listSchedules,
		runScheduleNow,
		updateSchedule,
		type ScheduleRunView,
		type ScheduleView,
	} from "#lib/codeApi.ts";
	import CodeConfirmDialog from "./CodeConfirmDialog.svelte";
	import ScheduleEditor from "./ScheduleEditor.svelte";
	import ScheduleHistory from "./ScheduleHistory.svelte";
	import { codeDeviceList } from "#lib/stores/codeDeviceList.svelte.ts";
	import { formatWhen, RUN_STATUS_TONE } from "#lib/utils/scheduleFormat.ts";
	import { recurrenceLabel, runStatusLabel } from "./scheduleLabels";
	import ItemRow, { ROWS, type RowProblem } from "#lib/components/settings/ItemRow.svelte";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import { offerItem, topicItem } from "#lib/settings/topicItem.svelte.ts";
	import * as s from "#lib/components/overlay/styles.ts";

	const params = $derived(page.url.searchParams);
	const scheduleId = $derived(params.get("schedule"));
	const editing = $derived(params.get("edit") === "1");
	const creating = $derived(params.get("new") === "1");

	let schedules = $state<ScheduleView[]>([]);
	let limit = $state(20);
	let loading = $state(true);
	let failure = $state<string | null>(null);
	let busyId = $state<string | null>(null);
	let notice = $state<{ id: string; run: ScheduleRunView } | null>(null);
	/** Counts "Run now", so that the open history shows the run at once. */
	let ran = $state(0);
	let confirmDelete = $state<ScheduleView | null>(null);

	// Which kinds this deployment offers this user. The filter only exists when
	// there is more than one to choose between.
	const chatOn = $derived(page.data.chatSchedulesEnabled === true);
	const agentOn = $derived(page.data.codeSchedulesEnabled === true);
	const filterShown = $derived(chatOn && agentOn);
	const requested = $derived(params.get("kind"));
	const filter = $derived<"all" | "chat" | "agent">(
		!filterShown
			? agentOn && !chatOn
				? "agent"
				: chatOn && !agentOn
					? "chat"
					: "all"
			: requested === "chat" || requested === "agent"
				? requested
				: "all"
	);
	const shown = $derived(schedules.filter((x) => filter === "all" || x.kind === filter));
	// A new schedule is made as the filtered kind; under All the editor asks.
	const kind = $derived<"agent" | "chat" | undefined>(filter === "all" ? undefined : filter);

	const address = (extra: Record<string, string> = {}) => {
		const query = new URLSearchParams(filterShown && filter !== "all" ? { kind: filter } : {});
		for (const [key, value] of Object.entries(extra)) query.set(key, value);
		const text = query.toString();
		return `${base}/tools/schedules${text ? `?${text}` : ""}`;
	};
	const filterHref = (next: "all" | "chat" | "agent") =>
		`${base}/tools/schedules${next === "all" ? "" : `?kind=${next}`}`;
	// Back to the list is the browser's Back when the list is the entry before this one, as in
	// `SettingsFrame`; otherwise the list takes this one's place.
	let listIsBehind = false;
	/** Text typed in the editor and not saved. */
	let dirty = $state(false);
	afterNavigate(({ from, to, type, shallow }) => {
		if (shallow) return;
		dirty = false;
		// Edit takes the place of the schedule's own entry, so the same list stays behind it.
		if (type === "link" && to?.url.searchParams.has("edit")) return;
		const url = from?.url;
		listIsBehind = type === "link" && !!url && url.pathname + url.search === address();
	});
	const toList = () => {
		dirty = false;
		if (listIsBehind) history.back();
		else void goto(address(), { replaceState: true });
	};

	async function load() {
		try {
			const answer = await listSchedules();
			schedules = answer.schedules;
			setScheduleAttention(answer.schedules);
			limit = answer.limit;
			failure = null;
		} catch (err) {
			failure = err instanceof Error ? err.message : m["code.schedules.could_not_load"]();
		} finally {
			loading = false;
		}
	}

	// Coming back to the list (after a save, from the history) reads it afresh.
	let wasList = false;
	$effect(() => {
		const onList = !creating && !scheduleId;
		if (onList && !wasList && !loading) void load();
		wasList = onList;
	});

	onMount(() => {
		void load();
		return visibleInterval(() => {
			if (!editing && !creating) void load();
		}, 15_000);
	});

	async function toggle(schedule: ScheduleView) {
		busyId = schedule.id;
		try {
			await updateSchedule(schedule.id, { enabled: !schedule.enabled });
			await load();
		} catch (err) {
			failure = err instanceof Error ? err.message : m["code.schedules.could_not_change"]();
		} finally {
			busyId = null;
		}
	}

	async function runNow(schedule: ScheduleView) {
		busyId = schedule.id;
		notice = null;
		try {
			const { run } = await runScheduleNow(schedule.id);
			notice = { id: schedule.id, run };
			ran += 1;
			await load();
		} catch (err) {
			failure = err instanceof Error ? err.message : m["code.schedules.could_not_run"]();
		} finally {
			busyId = null;
		}
	}

	async function remove(schedule: ScheduleView) {
		await deleteSchedule(schedule.id);
		confirmDelete = null;
		if (scheduleId) toList();
		await load();
	}

	/** What a row says before where it runs: only what needs a look. */
	function problemOf(schedule: ScheduleView): RowProblem | null {
		if (!schedule.enabled)
			return schedule.disabledReason
				? { label: schedule.disabledReason, tone: "bad", testid: "row-problem" }
				: null;
		if (schedule.accessIssue)
			return { label: schedule.accessIssue, tone: "warn", testid: "row-problem" };
		if (schedule.lastStatus && RUN_STATUS_TONE[schedule.lastStatus] === "bad")
			return {
				label: m["code.schedules.last_run_was"]({ status: runStatusLabel(schedule.lastStatus) }),
				tone: "bad",
				testid: "row-problem",
			};
		return null;
	}

	const deviceOnline = (schedule: ScheduleView) => {
		// Only an agent schedule has a machine to be offline.
		if (schedule.kind !== "agent") return true;
		const id = schedule.target.deviceId;
		return codeDeviceList.devices.find((d) => d.id === id)?.online === true;
	};

	const prefill = $derived({
		deviceId: params.get("device") ?? undefined,
		workspaceId: params.get("ws") ?? undefined,
		sessionId: params.get("agent") ?? undefined,
		conversationId: params.get("conversation") ?? undefined,
	});
	const edited = $derived(schedules.find((x) => x.id === scheduleId));

	offerItem(
		() => {
			if (creating)
				return { key: "new", title: m["code.schedule_editor.title_new"](), close: toList, dirty };
			if (scheduleId && editing)
				return { key: "edit", title: m["code.schedule_editor.title_edit"](), close: toList, dirty };
			if (scheduleId)
				return {
					key: "schedule",
					title: edited?.name ?? m["code.schedule_history.heading"](),
					close: toList,
				};
			return null;
		},
		{ addressed: true }
	);
</script>

{#snippet power(schedule: ScheduleView)}
	<button
		type="button"
		role="switch"
		aria-checked={schedule.enabled}
		aria-label={schedule.enabled
			? m["code.schedules.turn_off"]({ name: schedule.name })
			: m["code.schedules.turn_on"]({ name: schedule.name })}
		class="relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors {schedule.enabled
			? 'bg-accent-solid'
			: 'bg-line-strong'} disabled:opacity-50"
		disabled={busyId === schedule.id}
		onclick={() => toggle(schedule)}
	>
		<span
			class="absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform {schedule.enabled
				? 'translate-x-4'
				: ''}"
		></span>
	</button>
{/snippet}

{#snippet details(schedule: ScheduleView)}
	<div class={s.card(false)} data-testid="schedule-details" data-schedule-name={schedule.name}>
		<div class={s.CARD_BODY}>
			<div class="flex items-start justify-between gap-3">
				<div class="min-w-0">
					<span class="{s.PILL} {s.PILL_TONES.neutral}" data-testid="schedule-kind">
						{schedule.kind === "chat"
							? m["code.schedules.kind_chat"]()
							: m["code.schedules.kind_agent"]()}
					</span>
					<p class="text-sm break-words text-ink-muted" data-testid="schedule-target">
						{schedule.targetLabel}
					</p>
					<ScheduleCreatedBy createdBy={schedule.createdBy} class="mt-0.5" />
				</div>
				{@render power(schedule)}
			</div>

			<dl class="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
				<div class="min-w-0">
					<dt class="text-ink-faint">{m["code.schedules.repeats"]()}</dt>
					<dd class="break-words text-ink">
						{recurrenceLabel(schedule.recurrence)}
						<span class="text-ink-muted">· {schedule.timezone}</span>
					</dd>
				</div>
				<div class="min-w-0">
					<dt class="text-ink-faint">{m["code.schedules.next_run"]()}</dt>
					<dd class="text-ink" data-testid="next-run">
						{#if schedule.enabled}
							<!-- In the schedule's own zone, named: the browser's zone may differ. -->
							{formatWhen(schedule.nextRunAt, schedule.timezone)}
							<span class="text-ink-muted">· {schedule.timezone}</span>
						{:else}
							{m["code.schedules.off"]()}
						{/if}
					</dd>
				</div>
				<div class="min-w-0">
					<dt class="text-ink-faint">{m["code.schedules.last_run"]()}</dt>
					<dd class="flex flex-wrap items-center gap-1.5 text-ink">
						{#if schedule.lastStatus}
							<span
								class="{s.PILL} {s.PILL_TONES[RUN_STATUS_TONE[schedule.lastStatus]]}"
								data-testid="last-status"
							>
								{runStatusLabel(schedule.lastStatus)}
							</span>
							{#if schedule.lastRunAt}
								<span class="text-ink-muted"
									>{formatWhen(schedule.lastRunAt, schedule.timezone)}</span
								>
							{/if}
						{:else}
							<span class="text-ink-muted">{m["code.schedules.never"]()}</span>
						{/if}
					</dd>
				</div>
				{#if schedule.maxOccurrences !== undefined}
					<div class="min-w-0">
						<dt class="text-ink-faint">{m["code.schedules.runs"]()}</dt>
						<dd class="text-ink" data-testid="run-progress">
							{m["code.schedules.run_progress"]({
								fired: schedule.firedCount,
								max: schedule.maxOccurrences,
							})}
						</dd>
					</div>
				{/if}
			</dl>

			{#if schedule.again && schedule.enabled}
				<div class="mt-2 text-xs text-ink-muted" data-testid="planned-check">
					<p>
						{m["code.schedules.checks_again"]({
							when: formatWhen(schedule.again.at, schedule.timezone),
						})}
					</p>
					{#if schedule.again.note}
						<p class="break-words">{schedule.again.note}</p>
					{/if}
				</div>
			{/if}

			{#if schedule.disabledReason && !schedule.enabled}
				<p
					class="mt-2 flex items-start gap-1.5 rounded-lg bg-danger-subtle px-2.5 py-1.5 text-xs text-danger"
					data-testid="disabled-reason"
				>
					<LucideTriangleAlert class="mt-px size-3.5 shrink-0" />
					<span class="min-w-0 break-words">{schedule.disabledReason}</span>
				</p>
			{:else if schedule.accessIssue && schedule.enabled}
				<p
					class="mt-2 flex items-start gap-1.5 rounded-lg bg-warn-subtle px-2.5 py-1.5 text-xs text-warn"
					data-testid="access-issue"
				>
					<LucideTriangleAlert class="mt-px size-3.5 shrink-0" />
					<span class="min-w-0 break-words">{schedule.accessIssue}</span>
				</p>
			{:else if !deviceOnline(schedule) && schedule.enabled}
				<p class="mt-2 text-xs text-ink-muted">
					{m["code.schedules.offline_note"]()}
				</p>
			{/if}

			{#if notice?.id === schedule.id}
				<p class="{s.NOTICE} mt-2 break-words" data-testid="run-notice">
					{notice.run.detail
						? m["code.schedules.run_notice"]({
								status: runStatusLabel(notice.run.status),
								detail: notice.run.detail,
							})
						: runStatusLabel(notice.run.status)}
				</p>
			{/if}

			<div class="mt-3 flex flex-wrap gap-2">
				<button
					type="button"
					class={s.CARD_ACTION}
					disabled={busyId === schedule.id}
					onclick={() => runNow(schedule)}
				>
					<LucidePlay class="size-3.5" />
					{m["code.schedules.run_now"]()}
				</button>
				<a
					href={address({ schedule: schedule.id, edit: "1" })}
					data-sveltekit-replacestate
					class={s.CARD_ACTION}
				>
					<LucidePencil class="size-3.5" />
					{m["code.schedules.edit"]()}
				</a>
				<button type="button" class={s.CARD_DESTRUCTIVE} onclick={() => (confirmDelete = schedule)}>
					<LucideTrash2 class="size-3.5" />
					{m["code.schedules.delete"]()}
				</button>
			</div>
		</div>
	</div>
{/snippet}

{#if creating}
	<ScheduleEditor {prefill} {kind} onsaved={toList} oncancel={topicItem.leave} bind:dirty />
{:else if scheduleId && editing}
	{#if edited}
		{#key edited.id}
			<ScheduleEditor
				editing={edited}
				{kind}
				onsaved={toList}
				oncancel={topicItem.leave}
				bind:dirty
			/>
		{/key}
	{:else if loading}
		<p class="text-sm text-ink-muted">{m["code.schedules.loading"]()}</p>
	{:else}
		<div class={s.ERROR}>{m["code.schedules.no_such"]()}</div>
	{/if}
{:else if scheduleId}
	<ScheduleHistory {scheduleId} {ran}>
		{#if failure}<div class="{s.ERROR} mb-4" role="alert">{failure}</div>{/if}
		{#if edited}{@render details(edited)}{/if}
	</ScheduleHistory>
{:else}
	<div class={s.EMBEDDED} data-testid="schedules-list">
		<div class={s.PANEL}>
			<div class={s.HEADER}>
				<p class={s.SUBTITLE}>
					{filter === "chat"
						? m["code.schedules.subtitle_chat"]()
						: filter === "agent"
							? m["code.schedules.subtitle"]()
							: m["code.schedules.subtitle_all"]()}
				</p>
			</div>

			{#if filterShown}
				<!-- A gray segmented pill. Links, not buttons: the filter is the address, so it survives reload and back. -->
				<div
					class="mb-4 flex w-fit rounded-lg bg-sunken p-0.5"
					role="group"
					aria-label={m["code.schedules.filter_label"]()}
					data-testid="schedules-filter"
				>
					{#each [{ key: "all", label: m["code.schedules.filter_all"]() }, { key: "chat", label: m["code.schedules.filter_chats"]() }, { key: "agent", label: m["code.schedules.filter_agents"]() }] as const as option (option.key)}
						<a
							href={filterHref(option.key)}
							data-testid="schedules-filter-{option.key}"
							aria-current={filter === option.key ? "true" : undefined}
							class="rounded-md px-3 py-1 text-xs font-medium transition-colors {filter ===
							option.key
								? 'bg-surface text-ink shadow-xs'
								: 'text-ink-muted hover:text-ink'}"
						>
							{option.label}
						</a>
					{/each}
				</div>
			{/if}

			{#if shown.length > 0}
				<div class="mb-3 flex items-center justify-between gap-3">
					<p class="text-sm text-ink-muted">
						{m["code.schedules.on_up_to"]({
							on: shown.filter((x) => x.enabled).length,
							limit,
						})}
					</p>
					<!-- With nothing listed the empty state below offers it, once. -->
					<a href={address({ new: "1" })} class={s.PRIMARY} data-testid="new-schedule">
						<LucidePlus class="size-4" />
						{m["code.schedules.new"]()}
					</a>
				</div>
			{/if}

			{#if failure}
				<div class="{s.ERROR} mb-4" role="alert">{failure}</div>
			{/if}

			{#if loading}
				<p class="text-sm text-ink-muted">{m["code.schedules.loading"]()}</p>
			{:else if shown.length === 0}
				<div class={s.EMPTY}>
					<LucideClock class={s.EMPTY_ICON} />
					<p class={s.EMPTY_TITLE}>{m["code.schedules.empty_title"]()}</p>
					<p class="{s.EMPTY_DETAIL} text-center">
						{filter === "chat"
							? m["code.schedules.empty_detail_chat"]()
							: filter === "agent"
								? m["code.schedules.empty_detail"]()
								: m["code.schedules.empty_detail_all"]()}
					</p>
					<a href={address({ new: "1" })} class={s.PRIMARY} data-testid="new-schedule">
						<LucidePlus class="size-4" />
						{m["code.schedules.new"]()}
					</a>
				</div>
			{:else}
				<ul class={ROWS}>
					{#each shown as schedule (schedule.id)}
						{#snippet onOff()}{@render power(schedule)}{/snippet}
						<ItemRow
							title={schedule.name}
							detail={recurrenceLabel(schedule.recurrence)}
							facts={[
								schedule.enabled &&
									m["code.schedules.next"]({
										when: formatWhen(schedule.nextRunAt, schedule.timezone),
									}),
								schedule.targetLabel,
							]}
							problem={problemOf(schedule)}
							testid="schedule-row"
							href={address({ schedule: schedule.id })}
							end={onOff}
						/>
					{/each}
				</ul>
			{/if}

			<div class="mt-4">
				<LearnMore>
					<p>{m["code.schedules.tips.spacing"]()}</p>
					<p>{m["code.schedules.tips.offline"]()}</p>
					<p>{m["code.schedules.tips.skipped"]()}</p>
					<p>{m["code.schedules.tips.failures"]()}</p>
					<p>{m["code.schedules.tips.chat"]()}</p>
				</LearnMore>
			</div>
		</div>
	</div>
{/if}

{#if confirmDelete}
	{@const target = confirmDelete}
	<CodeConfirmDialog
		title={m["code.schedules.delete_title"]()}
		target={target.name}
		message={m["code.schedules.delete_message"]()}
		confirmLabel={m["code.schedules.delete_title"]()}
		busyLabel={m["code.schedules.deleting"]()}
		onconfirm={() => remove(target)}
		onclose={() => (confirmDelete = null)}
	/>
{/if}
