<!-- Settings → Language and location. -->
<script lang="ts">
	import { page } from "$app/state";
	import { SELECT_NATIVE } from "#lib/components/overlay/styles.ts";
	import { useSettingsStore } from "#lib/stores/settings.ts";
	import { saveNote } from "#lib/settings/saveNote.svelte.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { forgetLocaleCookie, localeLabel, rememberLocaleCookie } from "#lib/i18n/locale.ts";
	import { parseLocale, selectableLocales } from "#lib/i18n/resolve.ts";
	import LocationSettings from "#lib/components/settings/LocationSettings.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { parseLocationMode } from "#lib/utils/location.ts";

	const settings = useSettingsStore();

	// The language selector. Only real locales are listed; the pseudo-locale
	// (en-XA) appears only where the server says it may (dev, or CHAT_PSEUDO_LOCALE).
	const pseudoAllowed = $derived(page.data.pseudoLocaleEnabled === true);
	const languages = $derived(selectableLocales(pseudoAllowed));

	function languageName(tag: string): string {
		return parseLocale(tag, false)
			? localeLabel(tag)
			: m["settings.application.language.pseudo_option"]({ tag });
	}

	// Whether the person has chosen a language (the saved setting), or follows the browser's.
	const languageChoice = $derived(parseLocale($settings.locale, pseudoAllowed) ?? "auto");

	/**
	 * Whether the server kept it. When it did not, the old choice is back in the list and the title
	 * says so: a reload would hide that.
	 */
	async function keep(locale: string): Promise<boolean> {
		const before = $settings.locale ?? "auto";
		if (await settings.instantSet({ locale }).catch(() => false)) return true;
		// Chosen again, so that the refused language is not sent with the next setting.
		await settings.instantSet({ locale: before }).catch(() => false);
		saveNote.fail();
		return false;
	}

	async function chooseLanguage(value: string) {
		if (value === "auto") {
			if (languageChoice === "auto") return;
			if (!(await keep("auto"))) return;
			forgetLocaleCookie();
			window.location.reload();
			return;
		}
		const next = parseLocale(value, pseudoAllowed);
		if (!next || next === languageChoice) return;
		// Saved before the reload: the server reads the saved choice first, so a
		// reload that outran the save would come back in the old language.
		if (!(await keep(next))) return;
		rememberLocaleCookie(next);
		window.location.reload();
	}
</script>

<svelte:head><title>{m["settings.menu.language"]()} · {m["settings.title"]()}</title></svelte:head>

<div class="flex max-w-3xl flex-col gap-6">
	<SettingsCard>
		<SettingRow
			label={m["settings.application.language.title"]()}
			for="language-select"
			description={m["settings.application.language.description"]()}
		>
			<select
				id="language-select"
				name="locale"
				class="{SELECT_NATIVE} sm:w-full"
				value={languageChoice}
				onchange={(e) => chooseLanguage(e.currentTarget.value)}
			>
				<option value="auto">{m["settings.application.language.auto_option"]()}</option>
				{#each languages as tag (tag)}
					<option value={tag}>{languageName(tag)}</option>
				{/each}
			</select>
		</SettingRow>
	</SettingsCard>

	<LocationSettings
		mode={parseLocationMode($settings.locationMode)}
		place={$settings.locationPlace ?? ""}
		onchange={(next) =>
			settings.update((s) => ({
				...s,
				...(next.mode !== undefined && { locationMode: next.mode }),
				...(next.place !== undefined && { locationPlace: next.place }),
			}))}
	/>
</div>
