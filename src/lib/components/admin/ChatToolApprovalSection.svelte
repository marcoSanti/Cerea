<!--
	Tool approvals (ADR 0147): what the chat's second option is on this deployment. Users have two
	choices in the chat, Ask and one more; here the administrator decides whether that one is Allow
	(every call runs) or Auto (a decision model reviews each call that writes, and anything it is
	not sure of comes to the user as a card). For Auto: the model, the threshold and the policy
	text, the same reviewer the agents use, set for everyone (`/admin/assistant/chat-tool-approval`).

	Two choices here are not a plain save. Auto needs a model, so choosing it without one waits for
	the model and both go together. And going to Allow takes the check away for all users, so it asks.
-->
<script lang="ts">
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { INPUT, NOTICE, NOTICE_WARN, SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import ChoiceRows from "#lib/components/settings/ChoiceRows.svelte";
	import ConfirmDialog from "#lib/components/settings/ConfirmDialog.svelte";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { adminSettings, type ChatToolSetting } from "#lib/settings/adminSettings.svelte.ts";
	import { Draft, offerDraft, saveOnEnter } from "#lib/settings/draft.svelte.ts";

	type Values = ChatToolSetting["settings"];

	const setting = adminSettings().chatTools;
	const values = $derived(setting.data?.settings);

	/** Auto was chosen and still needs its model: nothing is saved yet. */
	let autoWaits = $state(false);
	let askAllow = $state(false);
	const mode = $derived(autoWaits ? "auto" : (values?.mode ?? "allow"));

	const threshold = new Draft<number | null>(() => values?.threshold ?? null);
	const policy = new Draft(() => values?.instructions ?? "");
	const limits = $derived(setting.data?.limits);
	const thresholdBad = $derived(
		typeof threshold.value !== "number" ||
			(limits !== undefined &&
				(threshold.value < limits.thresholdMin || threshold.value > limits.thresholdMax))
	);

	const typed = $derived(threshold.dirty || policy.dirty);

	const change = (patch: Partial<Values>) =>
		setting.save(patch, values ? { shown: { settings: { ...values, ...patch } } } : {});

	function chooseMode(next: Values["mode"]) {
		if (next === mode) return;
		if (next === "auto") {
			if (values?.decisionModelId) void change({ mode: "auto" });
			else autoWaits = true;
		} else if (autoWaits) autoWaits = false;
		else askAllow = true;
	}
	async function chooseModel(id: string | null) {
		const kept = await change({
			decisionModelId: id,
			...(autoWaits && id ? { mode: "auto" as const } : {}),
		});
		if (kept) autoWaits = false;
	}

	async function save() {
		const from = {
			threshold: threshold.dirty ? threshold.over : null,
			policy: policy.dirty ? policy.over : null,
		};
		const settle = [threshold.sending(), policy.sending()];
		const kept = await setting.save(
			{
				...(threshold.dirty ? { threshold: Number(threshold.value) } : {}),
				...(policy.dirty ? { instructions: policy.value } : {}),
			},
			{
				unchanged: ({ settings: now }) =>
					(from.threshold === null || now.threshold === from.threshold) &&
					(from.policy === null || now.instructions === from.policy),
			}
		);
		settle.forEach((done) => done(kept));
	}
	function discard() {
		threshold.reset();
		policy.reset();
	}
	offerDraft(() => ({
		dirty: typed,
		invalid: thresholdBad,
		busy: setting.busy,
		save,
		discard,
	}));
</script>

{#snippet intro()}
	<p>{m["admin.chat_tools.intro"]()}</p>
	<a
		href="{base}/admin/agents/review-log"
		class="mt-1 inline-flex min-h-8 items-center text-accent hover:underline max-lg:min-h-11"
		data-testid="chat-tools-log-link">{m["admin.auto.log.link"]()}</a
	>
{/snippet}

<TopicBody {setting} {intro} testid="chat-tool-approval">
	{#snippet children(data)}
		<SettingsCard title={m["admin.chat_tools.second_option"]()}>
			<ChoiceRows
				label={m["admin.chat_tools.second_option"]()}
				name="chat-tools-mode"
				value={mode}
				options={[
					{
						value: "allow",
						title: m["admin.chat_tools.allow"](),
						detail: m["admin.chat_tools.allow_detail"](),
						testid: "chat-tools-allow",
					},
					{
						value: "auto",
						title: m["admin.chat_tools.auto"](),
						detail: m["admin.chat_tools.auto_detail"](),
						testid: "chat-tools-auto",
					},
				]}
				onchange={chooseMode}
			/>
		</SettingsCard>

		<!-- Text typed for Auto and not saved yet stays in view when the choice goes to Allow. -->
		{#if mode === "auto" || typed}
			{#if data.killSwitchOn}
				<p class={NOTICE_WARN} data-testid="chat-tools-killswitch">
					{m["admin.auto.killswitch"]()}
				</p>
			{/if}
			{#if autoWaits}
				<p class={NOTICE_WARN} role="status" data-testid="chat-tools-needs-model">
					{m["admin.chat_tools.needs_model"]()}
				</p>
			{/if}

			<SettingsCard title={m["admin.chat_tools.reviewer"]()}>
				<SettingRow label={m["admin.chat_tools.model"]()} for="chat-tools-model">
					<select
						id="chat-tools-model"
						class="{SELECT_NATIVE} sm:w-full"
						value={data.settings.decisionModelId ?? ""}
						onchange={(event) => void chooseModel(event.currentTarget.value || null)}
						data-testid="chat-tools-model"
					>
						<!-- Auto cannot run without one, so there is no way back to none while it is on. -->
						<option value="" disabled={data.settings.decisionModelId !== null}
							>{m["admin.chat_tools.model_none"]()}</option
						>
						{#each data.decisionModels as id (id)}
							<option value={id}>{id}</option>
						{/each}
						{#if data.settings.decisionModelId && !data.decisionModels.includes(data.settings.decisionModelId)}
							<option value={data.settings.decisionModelId}>{data.settings.decisionModelId}</option>
						{/if}
					</select>
					{#snippet after()}
						{#if data.catalogue === "unreachable"}
							<p class="text-xs text-warn">{m["admin.chat_tools.catalogue_unreachable"]()}</p>
						{:else if data.catalogue === "no_gateway"}
							<p class="text-xs text-warn">{m["admin.chat_tools.catalogue_no_gateway"]()}</p>
						{:else if data.decisionModels.length === 0}
							<p class="text-xs text-warn">{m["admin.chat_tools.catalogue_none"]()}</p>
						{/if}
					{/snippet}
				</SettingRow>
				<SettingRow
					label={m["admin.chat_tools.threshold"]()}
					for="chat-tools-threshold"
					description={m["admin.chat_tools.threshold_detail"]()}
				>
					<input
						id="chat-tools-threshold"
						type="number"
						inputmode="decimal"
						step="0.01"
						min={data.limits.thresholdMin}
						max={data.limits.thresholdMax}
						bind:value={threshold.value}
						onkeydown={saveOnEnter}
						aria-invalid={thresholdBad}
						class="{INPUT} !w-28"
						data-testid="chat-tools-threshold"
					/>
				</SettingRow>
				<SettingRow
					stacked
					label={m["admin.chat_tools.instructions"]()}
					for="chat-tools-instructions"
				>
					<textarea
						id="chat-tools-instructions"
						bind:value={policy.value}
						rows="7"
						maxlength={data.limits.instructionsMax}
						class={INPUT}
						data-testid="chat-tools-instructions"
					></textarea>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<LearnMore label={m["admin.chat_tools.frame"]()}>
							<p class={NOTICE} data-testid="chat-tools-frame-top">{data.frame.top}</p>
							<p class={NOTICE}>{data.frame.bottom}</p>
						</LearnMore>
						<button
							type="button"
							class="min-h-8 text-sm text-accent hover:underline max-lg:min-h-11"
							onclick={() => (policy.value = data.frame.defaultInstructions)}
							data-testid="chat-tools-reset"
						>
							{m["admin.chat_tools.reset"]()}
						</button>
					</div>
				</SettingRow>
			</SettingsCard>
		{/if}
	{/snippet}
</TopicBody>

{#if askAllow}
	<ConfirmDialog
		title={m["admin.chat_tools.confirm_allow.title"]()}
		body={m["admin.chat_tools.confirm_allow.body"]()}
		cancel={m["settings.confirm.cancel"]()}
		confirm={m["admin.chat_tools.confirm_allow.confirm"]()}
		testid="chat-tools-confirm-allow"
		oncancel={() => (askAllow = false)}
		onconfirm={() => {
			askAllow = false;
			void change({ mode: "allow" });
		}}
	/>
{/if}
