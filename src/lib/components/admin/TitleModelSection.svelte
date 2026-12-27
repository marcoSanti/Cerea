<!--
	The model that writes chat titles. Only public models are offered; Automatic uses each chat's
	own model (`/admin/assistant/titles`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().titleModel;
</script>

<TopicBody {setting} intro={m["admin.titles.description"]()} envName="TITLE_MODEL">
	{#snippet children(data)}
		<SettingsCard>
			<SettingRow
				label={m["admin.titles.label"]()}
				for="title-model"
				description={m["admin.titles.hint"]()}
			>
				<!-- A saved model that does not apply keeps its own entry, so choosing Automatic is a
				     change, and clears it. -->
				<select
					id="title-model"
					class="{SELECT_NATIVE} sm:w-full"
					value={data.model ?? data.unused_model ?? ""}
					onchange={(event) => {
						const model = event.currentTarget.value || null;
						void setting.save({ model }, { shown: { model, unused_model: null } });
					}}
					disabled={!data.configurable}
					data-testid="title-model"
				>
					<option value="">{m["admin.titles.automatic"]()}</option>
					{#each data.available_models as option (option.id)}
						<option value={option.id}>
							{option.name}{option.reasoning ? ` (${m["admin.titles.reasoning"]()})` : ""}
						</option>
					{/each}
					{#if data.unused_model}
						<option value={data.unused_model} disabled>{data.unused_model}</option>
					{/if}
				</select>
				{#snippet after()}
					{#if data.unused_model}
						<p class="text-xs text-warn" data-testid="title-model-unused">
							{m["admin.titles.unused"]({ model: data.unused_model })}
						</p>
					{/if}
				{/snippet}
			</SettingRow>
		</SettingsCard>
	{/snippet}
</TopicBody>
