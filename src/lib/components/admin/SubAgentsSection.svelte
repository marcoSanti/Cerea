<!--
	Whether the assistant may hand work to sub-agents: the `delegate` tool and the `research`
	preset. On by default; this is the deployment's off switch (`/admin/assistant/sub-agents`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import Rich from "#lib/i18n/Rich.svelte";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().subAgents;
</script>

{#snippet code(text: string)}<code>{text}</code>{/snippet}
{#snippet intro()}
	<p>{m["admin.delegation.intro"]()}</p>
	<LearnMore>
		<p>
			<Rich
				parts={m["admin.delegation.description"].parts({ preset: "research" })}
				tags={{ code }}
			/>
		</p>
	</LearnMore>
{/snippet}
{#snippet about()}
	<Rich
		parts={m["admin.delegation.allow.description"].parts({
			delegate: "delegate",
			research: "research",
		})}
		tags={{ code }}
	/>
{/snippet}

<TopicBody {setting} {intro} envName="CHAT_DELEGATION">
	{#snippet children(data)}
		<SettingsCard>
			<SwitchRow
				name="delegation"
				label={m["admin.delegation.allow.title"]()}
				description={about}
				checked={data.enabled}
				disabled={!data.configurable}
				testid="delegation-toggle"
				onchange={(enabled) => void setting.save({ enabled }, { shown: { enabled } })}
			/>
		</SettingsCard>
	{/snippet}
</TopicBody>
