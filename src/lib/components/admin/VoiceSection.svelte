<!--
	How the composer does dictation: the browser's own speech recognition, a recording transcribed
	by the transcription model through the gateway, or nothing. One choice, so the two microphones
	never show together. And the transcription model itself (`/admin/assistant/voice`).
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { m } from "#lib/paraglide/messages.js";
	import { ERROR, NOTICE_WARN, SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import ChoiceRows from "#lib/components/settings/ChoiceRows.svelte";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import ModelAccount from "#lib/components/admin/ModelAccount.svelte";
	import { adminSettings, type DictationMode } from "#lib/settings/adminSettings.svelte.ts";

	const dictation = adminSettings().dictation;
	const transcription = adminSettings().transcription;
	onMount(() => void transcription.load());

	const options: { value: DictationMode; title: string; detail: string }[] = [
		{
			value: "browser",
			title: m["admin.voice.option.browser.title"](),
			detail: m["admin.voice.option.browser.detail"](),
		},
		{
			value: "model",
			title: m["admin.voice.option.model.title"](),
			detail: m["admin.voice.option.model.detail"](),
		},
		{
			value: "off",
			title: m["admin.voice.option.off.title"](),
			detail: m["admin.voice.option.off.detail"](),
		},
	];
</script>

<TopicBody setting={dictation} intro={m["admin.voice.description"]()} envName="CHAT_DICTATION">
	{#snippet children(data)}
		<SettingsCard title={m["admin.voice.dictation.title"]()}>
			<ChoiceRows
				label={m["admin.voice.dictation.title"]()}
				name="dictation"
				{options}
				value={data.mode}
				disabled={!data.configurable}
				onchange={(mode) => void dictation.save({ mode }, { shown: { mode } })}
			/>
		</SettingsCard>
		{#if data.legacyTranscription}
			<p class={NOTICE_WARN} data-testid="voice-legacy">
				{m["admin.voice.model_state.legacy"]()}
			</p>
		{/if}

		<SettingsCard title={m["admin.voice.transcription.title"]()}>
			{#if transcription.data}
				{@const model = transcription.data}
				<SettingRow
					label={m["admin.voice.transcription.label"]()}
					for="transcription-model"
					description={m["admin.voice.transcription.grant_hint"]()}
				>
					<select
						id="transcription-model"
						class="{SELECT_NATIVE} sm:w-full"
						value={model.stored_model ?? ""}
						onchange={(event) => {
							const chosen = event.currentTarget.value || null;
							void transcription.save({ model: chosen }, { shown: { stored_model: chosen } });
						}}
						data-testid="transcription-model"
					>
						<option value="">{m["admin.voice.transcription.default"]()}</option>
						{#each model.available_models as name (name)}
							<option value={name}>{name}</option>
						{/each}
						{#if model.stored_model && !model.available_models.includes(model.stored_model)}
							<option value={model.stored_model}>{model.stored_model}</option>
						{/if}
					</select>
					{#snippet after()}
						<ModelAccount data={model} none={m["admin.voice.transcription.none"]()} area="voice" />
						{#if transcription.saveFailure}
							<p class={ERROR} role="alert">{transcription.saveFailure}</p>
						{/if}
						<LearnMore><p>{m["admin.voice.transcription.hint"]()}</p></LearnMore>
					{/snippet}
				</SettingRow>
			{:else if transcription.loadFailure}
				<p class="p-4 text-sm text-danger" role="alert">{transcription.loadFailure}</p>
			{:else}
				<p class="p-4 text-sm text-ink-muted">{m["admin.common.loading"]()}</p>
			{/if}
		</SettingsCard>
	{/snippet}
</TopicBody>
