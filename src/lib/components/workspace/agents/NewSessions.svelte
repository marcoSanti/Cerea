<!-- Resources → Agents → New coding sessions: the step and the model every new session begins with. -->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import {
		agentSettings,
		changeReview,
		noDecisionModel,
	} from "#lib/settings/agentSettings.svelte.ts";
	import type { PermissionStep } from "#lib/types/machineProtocolConstants.ts";

	const setting = agentSettings().review;
</script>

<TopicBody {setting} intro={m["workspace.agents.start_lede"]()} testid="agents-sessions">
	{#snippet children(view)}
		{@const step = view.settings.sessionStartStep ?? "ask"}
		{@const chosen = view.settings.sessionStartModel ?? ""}
		{@const models = view.sessionModels ?? []}
		<SettingsCard>
			<SettingRow
				label={m["workspace.agents.start_step"]()}
				for="agents-start-step-select"
				testid="agents-start-step"
			>
				<select
					id="agents-start-step-select"
					class="{SELECT_NATIVE} sm:w-full"
					value={step}
					onchange={(event) =>
						void changeReview({ sessionStartStep: event.currentTarget.value as PermissionStep })}
					data-testid="agents-start-step-select"
				>
					<option value="deny">{m["code.permission_mode.plan"]()}</option>
					<option value="ask">{m["code.permission_mode.ask"]()}</option>
					<option value="auto">{m["code.permission_mode.auto"]()}</option>
					<option value="allow">{m["code.permission_mode.allow"]()}</option>
				</select>
				{#snippet after()}
					{#if step === "auto" && noDecisionModel(view)}
						<p class="text-xs text-warn" data-testid="agents-start-step-no-model">
							{m["code.auto.no_model"]()}
						</p>
					{/if}
				{/snippet}
			</SettingRow>
			<SettingRow label={m["workspace.agents.start_model"]()} for="agents-start-model-select">
				<select
					id="agents-start-model-select"
					class="{SELECT_NATIVE} sm:w-full"
					value={chosen}
					onchange={(event) =>
						void changeReview({ sessionStartModel: event.currentTarget.value || null })}
					data-testid="agents-start-model-select"
				>
					<option value="">{m["workspace.agents.start_model_default"]()}</option>
					{#each models as model (model.id)}
						<option value={model.id}>{model.name}</option>
					{/each}
					{#if chosen && !models.some((model) => model.id === chosen)}
						<option value={chosen}>{chosen}</option>
					{/if}
				</select>
			</SettingRow>
		</SettingsCard>
	{/snippet}
</TopicBody>
