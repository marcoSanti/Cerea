<!--
	Starter suggestions: four ideas under the greeting on a new chat. Off by default
	(`/admin/assistant/starters`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().starters;
</script>

<TopicBody {setting} intro={m["admin.starters.intro"]()} envName="STARTER_SUGGESTIONS">
	{#snippet children(data)}
		<SettingsCard>
			<SwitchRow
				name="starters"
				label={m["admin.starters.label"]()}
				checked={data.enabled}
				disabled={!data.configurable}
				testid="starters-enabled"
				onchange={(enabled) => void setting.save({ enabled }, { shown: { enabled } })}
			/>
		</SettingsCard>
	{/snippet}
</TopicBody>
