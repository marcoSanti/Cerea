<!--
	Settings → Chats: what new chats start with, and the chats themselves.
	The settings hold *defaults*; a chat holds its own state (the composer's toggles write that).
-->
<script lang="ts">
	import type { SessionsDecision } from "#lib/stores/startedSessions.svelte.ts";
	import Select from "#lib/components/Select.svelte";
	import { CARD_ACTION_DANGER } from "#lib/components/overlay/styles.ts";
	import LucideTrash2 from "~icons/lucide/trash-2";
	import { useSettingsStore } from "#lib/stores/settings.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { goto } from "$app/navigation";
	import { error } from "#lib/stores/errors.ts";
	import { base } from "#lib/utils/base.ts";
	import { page } from "$app/state";
	import { webSearchUnavailableReason } from "#lib/utils/webSearchAvailability.ts";
	import { deleteAllChats } from "#lib/utils/chatApi.ts";
	import { projectsChanged } from "#lib/stores/projectsRevision.ts";
	import { chatsChanged } from "#lib/stores/codeSessionChats.svelte.ts";
	import { errorSentence } from "#lib/utils/apiV3Sentence.ts";
	import { onMount, tick } from "svelte";
	import { scrollToAnchor } from "#lib/utils/scrollToAnchor.ts";
	import DeleteAllConversationsModal from "#lib/components/DeleteAllConversationsModal.svelte";
	import DocumentReaderSetting from "#lib/components/settings/DocumentReaderSetting.svelte";
	import SettingsCard from "#lib/components/settings/SettingsCard.svelte";
	import SettingRow from "#lib/components/settings/SettingRow.svelte";
	import SwitchRow from "#lib/components/settings/SwitchRow.svelte";
	import { delayedLoading } from "#lib/utils/delayedLoading.svelte.ts";
	import SkeletonBusy from "#lib/components/skeleton/SkeletonBusy.svelte";
	import SkeletonFormRow from "#lib/components/skeleton/SkeletonFormRow.svelte";

	const settings = useSettingsStore();

	const webSearchUnavailable = $derived(
		webSearchUnavailableReason(
			page.data as { webSearchAvailable?: boolean; gatewayIsAdmin?: boolean }
		)
	);
	const taskModelId = $derived((page.data as { taskModelId?: string | null }).taskModelId ?? null);

	// The document reader row comes from a request of its own. The screen reveals once, when it has
	// answered: until then a skeleton stands in, so the row does not pop in later and move what is
	// below it. A request that hangs must not hide the rest with it: after this long the screen
	// shows anyway, and the late row fills in when it arrives.
	const PANE_REVEAL_CAP_MS = 3000;
	let capReached = $state(false);
	onMount(() => {
		const timer = setTimeout(() => (capReached = true), PANE_REVEAL_CAP_MS);
		return () => clearTimeout(timer);
	});
	let readerSettled = $state(false);
	const paneLoading = $derived(!capReached && !readerSettled);
	const sk = delayedLoading(() => paneLoading);
	// Hidden while loading and while a shown skeleton is still held: never both on screen.
	const paneHidden = $derived(paneLoading || sk.visible);

	let deleteAllOpen = $state(false);

	async function deleteAllConversations(sessions: SessionsDecision) {
		try {
			await deleteAllChats(sessions.agents);
			sessions.deleted();
			projectsChanged();
			chatsChanged();
			await goto(`${base}/`, { refreshAll: true });
		} catch (err) {
			console.error(err);
			$error = errorSentence(err, m["chat.entries.delete_failed"]());
		}
	}

	// Arriving at #tool-approvals (the composer shield's "Default for new chats"):
	// scroll the settings pane only, never the fixed app shell.
	// Once the pane has revealed: the anchor is inside content that is hidden until then.
	let anchored = false;
	$effect(() => {
		if (paneHidden || anchored) return;
		anchored = true;
		const id = location.hash.slice(1);
		if (id) void tick().then(() => scrollToAnchor(id));
	});
</script>

<svelte:head><title>{m["settings.menu.chats"]()} · {m["settings.title"]()}</title></svelte:head>

{#snippet webSearchAbout()}
	{m["settings.application.web_search.description"]()}
	{#if webSearchUnavailable}
		<span class="block text-warn">{webSearchUnavailable}</span>
	{/if}
{/snippet}

{#if sk.visible}
	<SkeletonBusy region="chats" label={m["app.skeleton.loading"]()}>
		<SkeletonFormRow count={5} />
	</SkeletonBusy>
{/if}
<div class="max-w-3xl flex-col gap-6 {paneHidden ? 'hidden' : 'flex'}">
	<SettingsCard title={m["settings.chats.new"]()}>
		<SwitchRow
			name="webSearchEnabled"
			label={m["settings.application.web_search.title"]()}
			description={webSearchAbout}
			disabled={!!webSearchUnavailable}
			checked={!webSearchUnavailable && $settings.webSearchEnabled !== false}
			onchange={(on) => settings.update((s) => ({ ...s, webSearchEnabled: on }))}
		/>
		<div id="tool-approvals" class="scroll-mt-4">
			<SettingRow
				label={m["settings.application.tool_approvals.title"]()}
				description={m["settings.application.tool_approvals.description"]()}
			>
				<Select
					class="sm:w-64"
					label={m["settings.application.tool_approvals.title"]()}
					value={$settings.toolApprovalPolicy ?? "manual"}
					options={[
						{ value: "manual", label: m["settings.application.tool_approvals.option.manual"]() },
						{
							value: "always-allow",
							label:
								page.data.chatSecondOption === "auto"
									? m["settings.application.tool_approvals.option.auto"]()
									: m["settings.application.tool_approvals.option.always_allow"](),
						},
					]}
					onchange={(v) =>
						settings.update((s) => ({
							...s,
							toolApprovalPolicy: v === "always-allow" ? "always-allow" : undefined,
						}))}
				/>
			</SettingRow>
		</div>
		<DocumentReaderSetting onsettled={() => (readerSettled = true)} />
		{#if page.data.pyodidePyPiInstallAllowed && !page.data.modelCodeOnServer}
			<SwitchRow
				name="pyodidePyPiInstallEnabled"
				label={m["settings.application.pypi.title"]()}
				description={m["settings.application.pypi.description_allowed"]()}
				checked={$settings.pyodidePyPiInstallEnabled !== false}
				onchange={(on) => settings.update((s) => ({ ...s, pyodidePyPiInstallEnabled: on }))}
			/>
		{/if}
		{#if taskModelId}
			<SettingRow
				label={m["settings.application.task_model.title"]()}
				description={m["settings.application.task_model.description"]()}
			>
				<p class="text-sm break-all text-ink-muted">{taskModelId}</p>
			</SettingRow>
		{/if}
	</SettingsCard>

	<button
		type="button"
		class="{CARD_ACTION_DANGER} w-fit"
		onclick={() => (deleteAllOpen = true)}
		data-testid="delete-all-chats"
	>
		<LucideTrash2 class="size-4" />
		{m["settings.application.delete_all.button"]()}
	</button>
</div>

<DeleteAllConversationsModal
	open={deleteAllOpen}
	onclose={() => (deleteAllOpen = false)}
	ondelete={deleteAllConversations}
/>
