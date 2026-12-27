<!--
	Resources → Agents → Reviewer (ADR 0109): whether a decision model judges the actions set to
	Reviewer, which one, and how sure it must be. Turning it on needs a model, so without one the
	switch waits for the model and both are saved together.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { INPUT, NOTICE_WARN, SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import ReviewNotice from "#lib/components/workspace/agents/ReviewNotice.svelte";
	import { agentSettings, changeReview } from "#lib/settings/agentSettings.svelte.ts";
	import { Draft, offerDraft, saveOnEnter } from "#lib/settings/draft.svelte.ts";
	import { THRESHOLD_MAX, THRESHOLD_MIN } from "#lib/types/AgentReview.ts";

	const setting = agentSettings().review;
	const values = $derived(setting.data?.settings);

	/** Turned on, and still without a model: nothing is saved yet. */
	let waits = $state(false);

	function turn(on: boolean) {
		if (on && !values?.decisionModelId) waits = true;
		else {
			waits = false;
			if (on !== values?.enabled) void changeReview({ enabled: on });
		}
	}
	async function chooseModel(id: string | null) {
		// A reviewer without a model cannot stay on.
		const enabled = id === null ? { enabled: false } : waits ? { enabled: true } : {};
		if (await changeReview({ decisionModelId: id, ...enabled })) waits = false;
	}

	const threshold = new Draft<number | null>(() => values?.threshold ?? null);
	const bad = $derived(
		typeof threshold.value !== "number" ||
			threshold.value < THRESHOLD_MIN ||
			threshold.value > THRESHOLD_MAX
	);
	async function save() {
		const from = threshold.over;
		const kept = await setting.save(
			{ threshold: Number(threshold.value) },
			{ unchanged: (now) => now.settings.threshold === from }
		);
		if (kept) threshold.reset();
		else threshold.rebase();
	}
	offerDraft(() => ({
		dirty: threshold.dirty,
		invalid: bad,
		busy: setting.busy,
		save,
		discard: () => threshold.reset(),
	}));
</script>

<TopicBody {setting} intro={m["workspace.agents.reviewer_lede"]()} testid="agents-reviewer">
	{#snippet children(view)}
		{@const model = view.settings.decisionModelId ?? ""}
		<ReviewNotice {view} log />
		<SettingsCard>
			<SwitchRow
				name="agents-enabled"
				label={m["workspace.agents.enabled"]()}
				description={m["workspace.agents.enabled_detail"]()}
				checked={waits || view.settings.enabled}
				disabled={view.decisionModels.length === 0 && !model}
				testid="agents-enabled"
				onchange={turn}
			/>
			<SettingRow label={m["workspace.agents.model"]()} for="agents-model">
				{#if view.decisionModels.length === 0}
					{#if model}
						<p class="text-sm">{m["workspace.agents.model_current"]({ model })}</p>
					{/if}
				{:else}
					<select
						id="agents-model"
						value={model}
						onchange={(event) => void chooseModel(event.currentTarget.value || null)}
						class="{SELECT_NATIVE} sm:w-full"
						data-testid="agents-model"
					>
						<option value="">{m["workspace.agents.model_choose"]()}</option>
						{#each view.decisionModels as id (id)}
							<option value={id}>{id}</option>
						{/each}
						{#if model && !view.decisionModels.includes(model)}
							<option value={model}>{model}</option>
						{/if}
					</select>
				{/if}
				{#snippet after()}
					{#if view.decisionModels.length === 0}
						<p class="text-xs text-ink-muted" data-testid="agents-no-models">
							{view.catalogue === "unreachable"
								? m["workspace.agents.model_unreachable"]()
								: view.catalogue === "no_gateway"
									? m["workspace.agents.model_no_gateway"]()
									: m["workspace.agents.model_none"]()}
						</p>
					{:else if waits}
						<p class={NOTICE_WARN} role="status" data-testid="agents-needs-model">
							{m["workspace.agents.needs_model"]()}
						</p>
					{/if}
				{/snippet}
			</SettingRow>
			<SettingRow
				label={m["workspace.agents.threshold"]()}
				for="agents-threshold"
				description={m["workspace.agents.threshold_detail"]({
					min: THRESHOLD_MIN,
					max: THRESHOLD_MAX,
				})}
			>
				<input
					id="agents-threshold"
					type="number"
					inputmode="decimal"
					min={THRESHOLD_MIN}
					max={THRESHOLD_MAX}
					step="0.01"
					bind:value={threshold.value}
					onkeydown={saveOnEnter}
					class="{INPUT} !w-28"
					aria-invalid={bad}
				/>
				{#snippet after()}
					{#if bad}
						<p class="text-sm text-danger" role="alert">
							{m["workspace.agents.threshold_bad"]({ min: THRESHOLD_MIN, max: THRESHOLD_MAX })}
						</p>
					{/if}
				{/snippet}
			</SettingRow>
		</SettingsCard>
	{/snippet}
</TopicBody>
