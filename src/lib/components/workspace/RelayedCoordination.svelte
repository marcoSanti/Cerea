<!--
	Resources -> Agents: the switch for relayed coordination (ADR 0121). On by default, per user. When
	it is on, an agent on one of the user's computers can read, message and start sessions on
	another of theirs, by the same permissions as agent coordination. The administrator can switch the
	feature off for the whole service; then this says so and the switch does nothing.
-->
<script lang="ts">
	import { page } from "$app/state";
	import { m } from "#lib/paraglide/messages.js";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { useSettingsStore } from "#lib/stores/settings.ts";

	const settings = useSettingsStore();
	const availableHere = $derived(
		(page.data as { codeRelayedCoordinationEnabled?: boolean }).codeRelayedCoordinationEnabled !==
			false
	);

	// Read from the shared store, so the change reaches every page at once and saves through the
	// one debounced path every other preference uses. Absent means on.
	const enabled = $derived($settings.relayedCoordinationEnabled !== false);
	function setEnabled(value: boolean) {
		settings.update((current) => ({ ...current, relayedCoordinationEnabled: value }));
	}
</script>

<div class="flex max-w-3xl flex-col gap-6" data-testid="relayed-coordination">
	<div class="text-sm text-ink-muted">
		<p>{m["workspace.agents.relay.lede"]()}</p>
		<LearnMore label={m["workspace.agents.how_works"]()} testid="relay-how">
			<p>{m["workspace.agents.relay.detail"]()}</p>
		</LearnMore>
	</div>
	<SettingsCard>
		<SwitchRow
			name="relayedCoordinationEnabled"
			label={m["workspace.agents.relay.label"]()}
			description={availableHere ? undefined : offHere}
			checked={enabled}
			disabled={!availableHere}
			onchange={setEnabled}
		/>
	</SettingsCard>
</div>

{#snippet offHere()}
	<span data-testid="relay-off-here">{m["workspace.agents.relay.off_here"]()}</span>
{/snippet}
