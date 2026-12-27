<!--
	Resources -> Agents: the switch for relayed coordination (ADR 0121). On by default, per user. When
	it is on, an agent on one of the user's computers can read, message and start sessions on
	another of theirs, by the same permissions as agent coordination. The administrator can switch the
	feature off for the whole service; then this says so and the switch does nothing.
-->
<script lang="ts">
	import { page } from "$app/state";
	import { m } from "#lib/paraglide/messages.js";
	import { SECTION_HEADING, SECTION_LEDE } from "#lib/components/overlay/styles.ts";
	import Switch from "#lib/components/Switch.svelte";
	import { useSettingsStore } from "#lib/stores/settings.ts";

	const settings = useSettingsStore();
	const availableHere = $derived(
		(page.data as { codeRelayedCoordinationEnabled?: boolean }).codeRelayedCoordinationEnabled !==
			false
	);

	// Read from the shared store, so the change reaches every page at once and saves through the
	// one debounced path every other preference uses. Absent means on.
	function getEnabled() {
		return $settings.relayedCoordinationEnabled !== false;
	}
	function setEnabled(value: boolean) {
		settings.update((current) => ({ ...current, relayedCoordinationEnabled: value }));
	}
</script>

<section
	id="relayed-coordination"
	aria-labelledby="relay-title"
	class="flex flex-col"
	data-testid="relayed-coordination"
>
	<div class="mb-2">
		<h3 id="relay-title" class={SECTION_HEADING}>{m["workspace.agents.relay.title"]()}</h3>
		<p class={SECTION_LEDE}>{m["workspace.agents.relay.lede"]()}</p>
	</div>
	<div class="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
		<div class="flex items-start gap-3 p-4">
			<Switch
				name="relayedCoordinationEnabled"
				bind:checked={getEnabled, setEnabled}
				disabled={!availableHere}
			/>
			<div class="text-sm">
				<p class="font-medium">{m["workspace.agents.relay.label"]()}</p>
				{#if !availableHere}
					<p class="mt-1 text-xs text-ink-muted" data-testid="relay-off-here">
						{m["workspace.agents.relay.off_here"]()}
					</p>
				{/if}
			</div>
		</div>
		<details class="p-4" data-testid="relay-how">
			<summary class="cursor-pointer text-sm font-medium"
				>{m["workspace.agents.how_works"]()}</summary
			>
			<p class="mt-2 text-xs text-ink-muted">{m["workspace.agents.relay.detail"]()}</p>
		</details>
	</div>
</section>
