<!--
	Whether code the model runs in the server sandbox may call the conversation's tools (code mode,
	ADR 0141). On by default; this is the deployment's off switch (`/admin/assistant/code-mode`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import Rich from "#lib/i18n/Rich.svelte";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().codeMode;
</script>

{#snippet code(text: string)}<code>{text}</code>{/snippet}
{#snippet intro()}
	<p>{m["admin.code_mode.intro"]()}</p>
	<LearnMore>
		<p>
			<Rich parts={m["admin.code_mode.description"].parts({ tools: "tools" })} tags={{ code }} />
		</p>
	</LearnMore>
{/snippet}
{#snippet about()}
	<Rich
		parts={m["admin.code_mode.allow.description"].parts({
			tools: "tools",
			execute_code: "execute_code",
		})}
		tags={{ code }}
	/>
{/snippet}

<TopicBody {setting} {intro} envName="CHAT_CODE_MODE">
	{#snippet children(data)}
		<SettingsCard>
			<SwitchRow
				name="code-mode"
				label={m["admin.code_mode.allow.title"]()}
				description={about}
				checked={data.enabled}
				disabled={!data.configurable}
				testid="code-mode-toggle"
				onchange={(enabled) => void setting.save({ enabled }, { shown: { enabled } })}
			/>
		</SettingsCard>
	{/snippet}
</TopicBody>
