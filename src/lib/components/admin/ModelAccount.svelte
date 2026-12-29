<!--
	Under a model picker of Administration: what is used now, and whether the administrator's own
	account may use it. Shared by the transcription model and the image model.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import type { GatewayModelSetting } from "#lib/settings/adminSettings.svelte.ts";

	interface Props {
		data: GatewayModelSetting;
		/** The sentence for a gateway with no such model. */
		none: string;
		/** The test ids' first word: "voice" or "images". */
		area: string;
	}

	let { data, none, area }: Props = $props();

	const reason = $derived(
		data.account_reason === "no_gateway"
			? m["admin.images.account_no_gateway"]()
			: data.account_reason === "gateway_unreachable"
				? m["admin.images.account_unreachable"]()
				: data.account_reason === "not_granted"
					? m["admin.images.account_not_granted"]()
					: m["admin.images.account_no_model"]()
	);
</script>

<div class="flex flex-col gap-1 text-xs text-ink-muted">
	<p data-testid="{area}-model-state">
		{#if data.available_models.length === 0 && !data.model}
			{none}
		{:else if data.model}
			{m["admin.images.current"]({ model: data.model })}
		{/if}
	</p>
	{#if data.account_available !== undefined}
		<p data-testid="{area}-account-state">
			{data.account_available
				? m["admin.images.account_yes"]()
				: m["admin.images.account_no"]({ reason })}
		</p>
	{/if}
</div>
