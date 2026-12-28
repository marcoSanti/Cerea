<script lang="ts">
	import { INPUT, SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { requestDeviceLocation } from "#lib/utils/deviceLocation.ts";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { Draft, offerDraft, saveOnEnter } from "#lib/settings/draft.svelte.ts";
	import { LOCATION_PLACE_MAX, type LocationMode } from "#lib/utils/location.ts";

	interface Props {
		mode: LocationMode;
		place: string;
		onchange: (next: { mode?: LocationMode; place?: string }) => void;
	}

	let { mode, place, onchange }: Props = $props();

	const typed = new Draft(() => place);
	offerDraft(() => ({
		dirty: mode === "place" && typed.dirty,
		save: () => {
			onchange({ place: typed.value.trim() });
			typed.reset();
		},
		discard: () => typed.reset(),
	}));

	// "unavailable" and "denied" keep the setting: nothing is shared until the
	// browser lets us read it.
	let deviceState = $state<"idle" | "checking" | "ok" | "denied" | "unavailable">("idle");

	async function choose(next: LocationMode) {
		onchange({ mode: next });
		if (next !== "device") {
			deviceState = "idle";
			return;
		}
		deviceState = "checking";
		const result = await requestDeviceLocation();
		deviceState = result.ok ? "ok" : result.reason;
	}

	const options: { value: LocationMode; label: () => string }[] = [
		{ value: "off", label: m["settings.location.option.off"] },
		{ value: "place", label: m["settings.location.option.place"] },
		{ value: "device", label: m["settings.location.option.device"] },
	];
</script>

<SettingsCard title={m["settings.location.heading"]()} note={m["settings.location.description"]()}>
	<SettingRow label={m["settings.location.mode_label"]()} for="location-mode">
		<select
			id="location-mode"
			name="locationMode"
			class="{SELECT_NATIVE} sm:w-full"
			value={mode}
			onchange={(e) => choose(e.currentTarget.value as LocationMode)}
		>
			{#each options as option (option.value)}
				<option value={option.value}>{option.label()}</option>
			{/each}
		</select>
		{#snippet after()}
			{#if mode === "device"}
				<p class="text-xs text-ink-muted" data-testid="location-device-note">
					{m["settings.location.device_note"]()}
				</p>
				{#if deviceState === "checking"}
					<p class="mt-1 text-xs text-ink-muted">
						{m["settings.location.checking"]()}
					</p>
				{:else if deviceState === "ok"}
					<p class="mt-1 text-xs text-ink-muted">
						{m["settings.location.available"]()}
					</p>
				{:else if deviceState === "denied"}
					<p class="mt-1 text-xs text-warn" role="alert">
						{m["settings.location.denied"]()}
					</p>
				{:else if deviceState === "unavailable"}
					<p class="mt-1 text-xs text-warn" role="alert">
						{m["settings.location.unavailable"]()}
					</p>
				{/if}
			{/if}
		{/snippet}
	</SettingRow>
	{#if mode === "place"}
		<SettingRow label={m["settings.location.place_label"]()} for="location-place">
			<input
				id="location-place"
				type="text"
				name="locationPlace"
				maxlength={LOCATION_PLACE_MAX}
				placeholder={m["settings.location.place_placeholder"]()}
				bind:value={typed.value}
				onkeydown={saveOnEnter}
				class={INPUT}
			/>
		</SettingRow>
	{/if}
</SettingsCard>
