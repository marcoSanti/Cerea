<!--
	Administration -> Agents (ADR 0109): the one switch. Each user chooses their own decision model,
	threshold, instructions and rows in Resources; the administrator only decides whether Auto may
	use a reviewer on this deployment at all.
-->
<script lang="ts">
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { NOTICE_WARN } from "#lib/components/overlay/styles.ts";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { adminSettings } from "#lib/settings/adminSettings.svelte.ts";

	const setting = adminSettings().agentReview;
</script>

{#snippet intro()}
	<p>{m["admin.auto.intro"]()}</p>
	<a
		href="{base}/admin/agents/review-log"
		class="mt-1 inline-flex min-h-8 items-center text-accent hover:underline max-lg:min-h-11"
		data-testid="auto-log-link">{m["admin.auto.log.link"]()}</a
	>
{/snippet}

<div id="auto-approval">
	<TopicBody {setting} {intro} testid="agent-review">
		{#snippet children(data)}
			{#if data.killSwitchOn}
				<p class={NOTICE_WARN} data-testid="auto-killswitch">{m["admin.auto.killswitch"]()}</p>
			{/if}
			<SettingsCard title={m["admin.auto.title"]()}>
				<SwitchRow
					name="auto-review"
					label={m["admin.auto.enabled"]()}
					description={m["admin.auto.enabled_detail"]()}
					checked={data.enabled}
					testid="auto-enabled"
					onchange={(enabled) => void setting.save({ enabled }, { shown: { enabled } })}
				/>
			</SettingsCard>
		{/snippet}
	</TopicBody>
</div>
