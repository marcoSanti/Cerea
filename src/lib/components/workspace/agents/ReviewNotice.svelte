<!-- Why Auto's reviewer does not run here, when it does not, and the way to the review log. -->
<script lang="ts">
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { NOTICE_WARN } from "#lib/components/overlay/styles.ts";
	import type { AgentReviewView } from "#lib/settings/agentSettings.svelte.ts";

	let { view, log = false }: { view: AgentReviewView; log?: boolean } = $props();
</script>

{#if view.killSwitchOn}
	<p class={NOTICE_WARN} data-testid="agents-killswitch">{m["workspace.agents.killswitch"]()}</p>
{:else if !view.deploymentEnabled}
	<p class={NOTICE_WARN} data-testid="agents-not-enabled">
		{m["workspace.agents.not_enabled"]()}
	</p>
{/if}
{#if log}
	<a
		href="{base}/settings/review-log"
		class="-mt-4 flex min-h-8 w-fit items-center text-sm text-accent hover:underline max-lg:min-h-11"
		data-testid="agents-log-link">{m["workspace.agents.log_link"]()}</a
	>
{/if}
