<!--
	Browser use (ADR 0144): whether browser setup is offered to users, the largest file the browser
	may download, and the site lists. Off by default (`/admin/assistant/browser`).
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { INPUT } from "#lib/components/overlay/styles.ts";
	import TopicBody from "#lib/components/settings/TopicBody.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { adminSettings, type BrowserSetting } from "#lib/settings/adminSettings.svelte.ts";
	import { Draft, offerDraft, saveOnEnter } from "#lib/settings/draft.svelte.ts";

	const setting = adminSettings().browser;
	const allowText = (data: BrowserSetting | null) => data?.sites_allow.join("\n") ?? "";
	const denyText = (data: BrowserSetting | null) => data?.sites_deny.join("\n") ?? "";
	const fileMb = (data: BrowserSetting | null) => data?.max_file_mb ?? 100;

	const maxFileMb = new Draft<number | null>(() => fileMb(setting.data));
	const allow = new Draft(() => allowText(setting.data));
	const deny = new Draft(() => denyText(setting.data));
	const drafts = [maxFileMb, allow, deny];
	const limits = $derived(setting.data?.limits.maxFileMb);
	const fileBad = $derived(
		!Number.isInteger(maxFileMb.value) ||
			(limits !== undefined &&
				(Number(maxFileMb.value) < limits.min || Number(maxFileMb.value) > limits.max))
	);

	const lines = (text: string) =>
		text
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean);

	/** Only the fields that were typed in are sent, so another administrator's change to the rest stays. */
	async function save() {
		const from = {
			file: maxFileMb.dirty ? maxFileMb.over : null,
			allow: allow.dirty ? allow.over : null,
			deny: deny.dirty ? deny.over : null,
		};
		const settle = drafts.map((draft) => draft.sending());
		const kept = await setting.save(
			{
				...(maxFileMb.dirty ? { max_file_mb: Number(maxFileMb.value) } : {}),
				...(allow.dirty ? { sites_allow: lines(allow.value) } : {}),
				...(deny.dirty ? { sites_deny: lines(deny.value) } : {}),
			},
			{
				unchanged: (now) =>
					(from.file === null || fileMb(now) === from.file) &&
					(from.allow === null || allowText(now) === from.allow) &&
					(from.deny === null || denyText(now) === from.deny),
			}
		);
		settle.forEach((done) => done(kept));
	}
	offerDraft(() => ({
		dirty: drafts.some((draft) => draft.dirty),
		invalid: fileBad,
		busy: setting.busy,
		save,
		discard: () => drafts.forEach((draft) => draft.reset()),
	}));
</script>

<TopicBody
	{setting}
	intro={m["admin.browser.description"]()}
	envName="CHAT_BROWSER_ENABLED"
	testid="browser-section"
>
	{#snippet children(data)}
		<SettingsCard>
			<SwitchRow
				name="browser"
				label={m["admin.browser.enable.title"]()}
				description={m["admin.browser.enable.description"]()}
				checked={data.enabled}
				disabled={!data.configurable}
				testid="browser-toggle"
				onchange={(enabled) => void setting.save({ enabled }, { shown: { enabled } })}
			/>
			<SettingRow
				label={m["admin.browser.files.label"]()}
				for="browser-max-file-mb"
				description={m["admin.browser.files.hint"]()}
			>
				<input
					id="browser-max-file-mb"
					type="number"
					inputmode="numeric"
					class="{INPUT} !w-28"
					bind:value={maxFileMb.value}
					onkeydown={saveOnEnter}
					min={limits?.min}
					max={limits?.max}
					aria-invalid={fileBad}
					disabled={!data.configurable}
					data-testid="browser-max-file-mb"
				/>
			</SettingRow>
		</SettingsCard>
		<SettingsCard title={m["admin.browser.sites.title"]()}>
			<SettingRow
				stacked
				label={m["admin.browser.sites.allow.label"]()}
				for="browser-sites-allow"
				description={m["admin.browser.sites.allow.hint"]()}
			>
				<textarea
					id="browser-sites-allow"
					class="{INPUT} min-h-24 font-mono"
					bind:value={allow.value}
					disabled={!data.configurable}
					spellcheck="false"
					autocapitalize="off"
					data-testid="browser-sites-allow"
				></textarea>
			</SettingRow>
			<SettingRow
				stacked
				label={m["admin.browser.sites.deny.label"]()}
				for="browser-sites-deny"
				description={m["admin.browser.sites.deny.hint"]()}
			>
				<textarea
					id="browser-sites-deny"
					class="{INPUT} min-h-24 font-mono"
					bind:value={deny.value}
					disabled={!data.configurable}
					spellcheck="false"
					autocapitalize="off"
					data-testid="browser-sites-deny"
				></textarea>
			</SettingRow>
		</SettingsCard>
	{/snippet}
</TopicBody>
