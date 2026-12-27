<!--
	The organisation's default look for slide decks: an accent colour, a font and a logo, all
	optional and off by default. Decks can still override them in their front matter
	(`/admin/assistant/slides`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import {
		CARD_ACTION_DANGER,
		ERROR,
		INPUT,
		SELECT_NATIVE,
	} from "#lib/components/overlay/styles.ts";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import { FONT_IDS, MAX_LOGO_DATA_URL } from "#lib/utils/slides/themes.ts";
	import { adminSettings, type SlidesSetting } from "#lib/settings/adminSettings.svelte.ts";
	import { Draft, offerDraft, saveOnEnter } from "#lib/settings/draft.svelte.ts";

	const FONT_NAMES: Record<(typeof FONT_IDS)[number], () => string> = {
		sans: m["admin.slides.font_sans"],
		serif: m["admin.slides.font_serif"],
		humanist: m["admin.slides.font_humanist"],
		mono: m["admin.slides.font_mono"],
	};
	const ACCENT = /^#[0-9a-f]{6}$/i;

	const setting = adminSettings().slides;
	const accent = new Draft(() => setting.data?.defaults.accent ?? "");
	const accentBad = $derived(accent.value.trim() !== "" && !ACCENT.test(accent.value.trim()));
	let logoFailure = $state<string | null>(null);

	/** One field at a time; an empty value turns that default off. */
	function choose(change: SlidesSetting["defaults"]) {
		void setting.save(change, {
			shown: { defaults: { ...setting.data?.defaults, ...change } },
		});
	}

	async function save() {
		const from = accent.over;
		const kept = await setting.save(
			{ accent: accent.value.trim() },
			{ unchanged: (now) => (now.defaults.accent ?? "") === from }
		);
		if (kept) accent.reset();
		else accent.rebase();
	}
	offerDraft(() => ({
		dirty: accent.dirty,
		invalid: accentBad,
		busy: setting.busy,
		save,
		discard: () => accent.reset(),
	}));

	function pickLogo(event: Event) {
		const file = (event.currentTarget as HTMLInputElement).files?.[0];
		if (!file) return;
		logoFailure = null;
		const reader = new FileReader();
		reader.onload = () => {
			const url = typeof reader.result === "string" ? reader.result : "";
			if (
				!url ||
				url.length > MAX_LOGO_DATA_URL ||
				!/^data:image\/(png|jpeg|webp|gif|svg\+xml);/.test(url)
			) {
				logoFailure = m["admin.slides.logo_invalid"]();
				return;
			}
			choose({ logo: url });
		};
		reader.readAsDataURL(file);
	}
</script>

<TopicBody {setting} intro={m["admin.slides.description"]()} envName="CHAT_SLIDES_DEFAULTS">
	{#snippet children(data)}
		<SettingsCard>
			<SettingRow label={m["admin.slides.font"]()} for="slides-font">
				<select
					id="slides-font"
					class="{SELECT_NATIVE} sm:w-full"
					value={data.defaults.font ?? ""}
					onchange={(event) => choose({ font: event.currentTarget.value })}
					disabled={!data.configurable}
					data-testid="slides-font"
				>
					<option value="">{m["admin.slides.off"]()}</option>
					{#each FONT_IDS as id (id)}
						<option value={id}>{FONT_NAMES[id]()}</option>
					{/each}
				</select>
			</SettingRow>
			<SettingRow
				label={m["admin.slides.accent"]()}
				for="slides-accent"
				description={m["admin.slides.accent_hint"]()}
			>
				<span class="flex items-center gap-2">
					{#if ACCENT.test(accent.value.trim())}
						<span
							class="size-6 flex-none rounded border border-line"
							style:background={accent.value.trim()}
						></span>
					{/if}
					<input
						id="slides-accent"
						class="{INPUT} !w-32"
						maxlength="7"
						bind:value={accent.value}
						onkeydown={saveOnEnter}
						disabled={!data.configurable}
						aria-invalid={accentBad}
						data-testid="slides-accent"
					/>
				</span>
			</SettingRow>
			<SettingRow label={m["admin.slides.logo"]()} for="slides-logo">
				{#if data.defaults.logo}
					<span class="flex items-center gap-3">
						<img
							src={data.defaults.logo}
							alt=""
							class="h-8 max-w-24 rounded border border-line object-contain"
						/>
						<button
							type="button"
							class={CARD_ACTION_DANGER}
							onclick={() => choose({ logo: "" })}
							disabled={!data.configurable}>{m["admin.slides.logo_remove"]()}</button
						>
					</span>
				{:else}
					<input
						id="slides-logo"
						type="file"
						accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
						class="w-full text-xs"
						onchange={pickLogo}
						disabled={!data.configurable}
						data-testid="slides-logo"
					/>
				{/if}
				{#snippet after()}
					{#if logoFailure}<p class={ERROR} role="alert">{logoFailure}</p>{/if}
				{/snippet}
			</SettingRow>
		</SettingsCard>
	{/snippet}
</TopicBody>
