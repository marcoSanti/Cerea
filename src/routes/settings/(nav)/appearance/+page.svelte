<!-- Settings → Appearance: how Cerea looks and feels for this user. Each choice shows at once. -->
<script lang="ts">
	import Select from "#lib/components/Select.svelte";
	import { useSettingsStore } from "#lib/stores/settings.ts";
	import { m } from "#lib/paraglide/messages.js";
	import SwatchGroup from "#lib/components/settings/SwatchGroup.svelte";
	import SegmentedGroup from "#lib/components/settings/SegmentedGroup.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { supportsHaptics } from "#lib/utils/haptics.ts";
	import {
		ACCENTS,
		ACCENT_SWATCHES,
		DEFAULT_ACCENT,
		parseAccent,
		parseSidebar,
		parseBackground,
		SIDEBARS,
		BACKGROUNDS,
		DEFAULT_SIDEBAR,
		DEFAULT_BACKGROUND,
		PATTERN_OFF_QUERY,
		type Sidebar,
		type Background,
		type Accent,
	} from "#lib/utils/palettes.ts";
	import { MediaQuery } from "svelte/reactivity";
	import { browser } from "$app/env";
	import { getThemePreference, setTheme, type ThemePreference } from "#lib/switchTheme.ts";
	import { saveNote } from "#lib/settings/saveNote.svelte.ts";

	// The pattern is off under these system settings (appearance.css); say so.
	const patternOff = new MediaQuery(PATTERN_OFF_QUERY);

	// Accent and tone names, as messages (the palette module only knows ids).
	const ACCENT_LABELS: Record<Accent, () => string> = {
		blue: m["settings.application.accent.option.blue"],
		violet: m["settings.application.accent.option.violet"],
		teal: m["settings.application.accent.option.teal"],
		green: m["settings.application.accent.option.green"],
		rose: m["settings.application.accent.option.rose"],
		orange: m["settings.application.accent.option.orange"],
	};

	const SIDEBAR_LABELS: Record<Sidebar, () => string> = {
		flat: m["settings.application.sidebar.option.flat"],
		contrast: m["settings.application.sidebar.option.contrast"],
	};
	const BACKGROUND_LABELS: Record<Background, () => string> = {
		none: m["settings.application.background.option.none"],
		glow: m["settings.application.background.option.glow"],
		bold: m["settings.application.background.option.bold"],
		starlight: m["settings.application.background.option.starlight"],
	};

	const settings = useSettingsStore();
	let themePref = $state<ThemePreference>(browser ? getThemePreference() : "system");
</script>

<svelte:head
	><title>{m["settings.application.appearance.heading"]()} · {m["settings.title"]()}</title
	></svelte:head
>

{#snippet backgroundHint()}
	<p id="background-desc">{m["settings.application.background.description"]()}</p>
	{#if patternOff.current}<p>{m["settings.application.background.hint"]()}</p>{/if}
{/snippet}
{#snippet sidebarHint()}
	<p id="sidebar-desc">{m["settings.application.sidebar.description"]()}</p>
{/snippet}

<div class="flex max-w-3xl flex-col gap-6">
	<SettingsCard>
		<SettingRow
			label={m["settings.application.theme.title"]()}
			description={m["settings.application.theme.description"]()}
		>
			<Select
				class="sm:w-44"
				label={m["settings.application.theme.title"]()}
				value={themePref}
				options={[
					{ value: "system", label: m["settings.application.theme.option.system"]() },
					{ value: "light", label: m["settings.application.theme.option.light"]() },
					{ value: "dark", label: m["settings.application.theme.option.dark"]() },
				]}
				onchange={(v) => {
					themePref = v as ThemePreference;
					setTheme(themePref);
					saveNote.show();
				}}
			/>
		</SettingRow>
		<SettingRow
			label={m["settings.application.accent.title"]()}
			description={m["settings.application.accent.description"]()}
		>
			<SwatchGroup
				label={m["settings.application.accent.title"]()}
				value={$settings.accent ?? DEFAULT_ACCENT}
				options={ACCENTS.map((a) => ({
					value: a,
					label: ACCENT_LABELS[a](),
					colour: ACCENT_SWATCHES[a],
				}))}
				onchange={(v) => settings.instantSet({ accent: parseAccent(v) })}
			/>
		</SettingRow>
		<SettingRow
			labelId="sidebar-title"
			label={m["settings.application.sidebar.title"]()}
			description={sidebarHint}
		>
			<SegmentedGroup
				label={m["settings.application.sidebar.title"]()}
				labelledby="sidebar-title"
				describedby="sidebar-desc"
				value={parseSidebar($settings.sidebar) ?? DEFAULT_SIDEBAR}
				options={SIDEBARS.map((v) => ({ value: v, label: SIDEBAR_LABELS[v]() }))}
				onchange={(v) => settings.instantSet({ sidebar: parseSidebar(v) })}
			/>
		</SettingRow>
		<SettingRow
			stacked
			labelId="background-title"
			label={m["settings.application.background.title"]()}
			description={backgroundHint}
		>
			<SegmentedGroup
				label={m["settings.application.background.title"]()}
				labelledby="background-title"
				describedby="background-desc"
				value={parseBackground($settings.background) ?? DEFAULT_BACKGROUND}
				options={BACKGROUNDS.map((v) => ({ value: v, label: BACKGROUND_LABELS[v]() }))}
				onchange={(v) => settings.instantSet({ background: parseBackground(v) })}
			/>
		</SettingRow>
		{#if supportsHaptics()}
			<SwitchRow
				name="hapticsEnabled"
				label={m["settings.application.haptics.title"]()}
				description={m["settings.application.haptics.description"]()}
				checked={$settings.hapticsEnabled}
				onchange={(on) => settings.update((s) => ({ ...s, hapticsEnabled: on }))}
			/>
		{/if}
	</SettingsCard>
</div>
