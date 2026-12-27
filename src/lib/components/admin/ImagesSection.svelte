<!--
	Image generation: the model the assistant's image tool draws with, and whether each generation
	waits for the user's approval (`/admin/assistant/images`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import ModelAccount from "#lib/components/admin/ModelAccount.svelte";
	import { adminSettings, type ImagesSetting } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().images;

	/** The server takes the choice as `model`, and answers with it as `stored_model`. */
	const choose = (chosen: string | null) =>
		setting.save({ model: chosen } as Partial<ImagesSetting>, { shown: { stored_model: chosen } });
</script>

<TopicBody {setting} intro={m["admin.images.description"]()}>
	{#snippet children(data)}
		<SettingsCard>
			<SettingRow
				label={m["admin.images.label"]()}
				for="image-model"
				description={m["admin.images.grant_hint"]()}
			>
				<select
					id="image-model"
					class="{SELECT_NATIVE} sm:w-full"
					value={data.stored_model ?? ""}
					onchange={(event) => void choose(event.currentTarget.value || null)}
					data-testid="image-model"
				>
					<option value="">{m["admin.images.default"]()}</option>
					{#each data.available_models as name (name)}
						<option value={name}>{name}</option>
					{/each}
					{#if data.stored_model && !data.available_models.includes(data.stored_model)}
						<option value={data.stored_model}>{data.stored_model}</option>
					{/if}
				</select>
				{#snippet after()}
					<ModelAccount {data} none={m["admin.images.none"]()} area="images" />
					<LearnMore><p>{m["admin.images.hint"]()}</p></LearnMore>
				{/snippet}
			</SettingRow>
			<SwitchRow
				name="image-ask-first"
				label={m["admin.images.ask_first.label"]()}
				description={m["admin.images.ask_first.detail"]()}
				checked={data.ask_first}
				testid="image-ask-first"
				onchange={(ask_first) => void setting.save({ ask_first }, { shown: { ask_first } })}
			/>
		</SettingsCard>
	{/snippet}
</TopicBody>
