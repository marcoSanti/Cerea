<!--
	Every file the session's agent showed the user, as a side-pane view beside
	Tasks, Changes, Files and Terminal: one row per path, newest first. A row
	opens the file the way its card in the conversation does (a phone's Back
	returns here); the arrow saves it, from Cerea's copy when there is one.
-->
<script lang="ts">
	import { onDestroy } from "svelte";
	import { m } from "#lib/paraglide/messages.js";
	import * as s from "#lib/components/overlay/styles.ts";
	import TypeTile from "#lib/components/artifacts/TypeTile.svelte";
	import SkeletonBusy from "#lib/components/skeleton/SkeletonBusy.svelte";
	import SkeletonRows from "#lib/components/skeleton/SkeletonRows.svelte";
	import { delayedLoading } from "#lib/utils/delayedLoading.svelte.ts";
	import { artifactIcon, artifactTag, fileIcon, fileTag } from "#lib/utils/artifactIcons.ts";
	import { callIdsOf } from "#lib/utils/agentCopy.ts";
	import { triggerBrowserDownload } from "#lib/utils/fileBytes.ts";
	import { fileKindLabel } from "#lib/utils/filePreview.ts";
	import {
		artifactKindOfPresented,
		presentedName,
		type PresentedFile,
	} from "#lib/utils/presentedFile.ts";
	import { presentedIdentifier } from "#lib/utils/presentedArtifacts.ts";
	import type { PresentedFilesStore } from "#lib/utils/presentedFiles.svelte.ts";
	import { sidePane } from "#lib/stores/sidePane.svelte.ts";
	import LucideDownload from "~icons/lucide/download";
	import LucideShapes from "~icons/lucide/shapes";

	interface Props {
		/** The files shown, oldest first; one shown again is there again. */
		files: PresentedFile[];
		store: PresentedFilesStore;
		/** The transcript is still on its way: nothing can be said to be missing yet. */
		pending?: boolean;
		/** An earlier part of the session is not loaded, so more may have been shown. */
		partial?: boolean;
		offline?: boolean;
	}

	let { files, store, pending = false, partial = false, offline = false }: Props = $props();

	let rows = $derived.by(() => {
		const latest = new Map<string, PresentedFile>();
		for (const file of files) {
			latest.delete(file.path);
			latest.set(file.path, file);
		}
		return [...latest.values()].reverse();
	});
	let reading = $derived(rows.length === 0 && (pending || !store.copiesRead));
	const sk = delayedLoading(() => reading);

	/** The session was left while a file was being kept: its answer opens nothing. */
	let left = false;
	onDestroy(() => (left = true));
	const uid = $props.id();

	/** What a row is doing, and what went wrong with it. */
	let busy = $state<Record<string, boolean>>({});
	let failed = $state<Record<string, string | undefined>>({});

	const copiesOf = (file: PresentedFile) => store.copies[file.path]?.versions.length ?? 0;
	/** Gone from the computer, with no copy: nothing to open or save. */
	const lost = (file: PresentedFile) =>
		store.live[file.path]?.state === "gone" && copiesOf(file) === 0;

	/** There are copies, but none of this show of the file. */
	const isOtherCopy = (file: PresentedFile) =>
		!file.callId.startsWith("kept:") &&
		copiesOf(file) > 0 &&
		!store.copies[file.path]?.versions.some((v) => callIdsOf(v).includes(file.callId));

	function kindLabel(file: PresentedFile): string {
		const kind = artifactKindOfPresented(file.kind);
		return kind ? m[`chat.artifact.kind.${kind}`]() : fileKindLabel(file.path, file.mime);
	}

	async function open(file: PresentedFile) {
		if (artifactKindOfPresented(file.kind)) {
			sidePane.openArtifact(presentedIdentifier(file.path));
			return;
		}
		// The first open of a file keeps it in Cerea, then opens it in the chat's file view.
		busy[file.path] = true;
		failed[file.path] = undefined;
		await store.openCopy(file);
		busy[file.path] = false;
		if (copiesOf(file) === 0) {
			failed[file.path] = offline
				? m["code.present.offline"]()
				: m["code.view.artifacts_download_instead"]();
			return;
		}
		// The user may have left the list while it was read.
		if (!left && sidePane.open && sidePane.view === "artifacts") sidePane.openArtifact(file.path);
	}

	async function download(file: PresentedFile) {
		busy[file.path] = true;
		failed[file.path] = undefined;
		try {
			// The file as last shown, not the copy of an earlier show.
			await store.openCopy(file);
			triggerBrowserDownload(file.path.split("/").pop() ?? file.path, await store.bytes(file.path));
			if (isOtherCopy(file)) failed[file.path] = m["code.present.other_copy"]();
		} catch {
			failed[file.path] = offline ? m["code.present.offline"]() : m["code.present.unreadable"]();
		} finally {
			busy[file.path] = false;
		}
	}
</script>

<div
	class="scrollbar-custom flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
	data-testid="code-artifacts"
>
	{#if store.copiesFailed}
		<p class="{s.ERROR} flex items-center gap-2" role="alert">
			<span class="flex-1">{m["artifacts.list.load_failed"]()}</span>
			<button type="button" class="underline" onclick={() => void store.reloadCopies()}>
				{m["code.view.retry"]()}
			</button>
		</p>
	{/if}
	{#if rows.length > 0}
		<ul class="flex flex-col gap-1">
			{#each rows as file, i (file.path)}
				{@const kind = artifactKindOfPresented(file.kind)}
				{@const name = presentedName(file)}
				{@const count = copiesOf(file)}
				{@const canOpen = !lost(file) && (kind !== undefined || store.copyable(file) || count > 0)}
				<li class="rounded-lg hover:bg-hover" data-testid="code-artifact">
					<div class="flex items-center gap-1">
						<button
							type="button"
							class="flex min-w-0 flex-1 items-center gap-3 rounded-lg p-2 text-left disabled:cursor-default"
							disabled={!canOpen}
							aria-busy={busy[file.path]}
							aria-describedby="{uid}-{i}"
							aria-label={canOpen ? m["chat.file_card.open_label"]({ name }) : undefined}
							title={file.path}
							onclick={() => {
								if (!busy[file.path]) void open(file);
							}}
						>
							<TypeTile
								icon={kind ? artifactIcon(kind) : fileIcon(file.path, file.mime)}
								tag={kind ? artifactTag(kind) : fileTag(file.path)}
							/>
							<span class="min-w-0 flex-1">
								<span class="block truncate text-sm font-medium text-ink">{name}</span>
								<span id="{uid}-{i}" class="block truncate text-xs text-ink-muted">
									{kindLabel(file)}{#if count > 1}
										· {m["artifacts.list.versions"]({ count })}{/if} · {file.path}
								</span>
								{#if lost(file)}
									<span class="block text-xs text-ink-muted">{m["code.present.gone"]()}</span>
								{/if}
							</span>
						</button>
						{#if !lost(file)}
							<button
								type="button"
								class="mr-1 flex size-8 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-sunken hover:text-ink aria-busy:opacity-60 max-sm:size-11"
								aria-busy={busy[file.path]}
								aria-label={m["artifacts.list.download"]({ name })}
								title={m["artifacts.list.download"]({ name })}
								onclick={() => {
									if (!busy[file.path]) void download(file);
								}}
							>
								<LucideDownload class="size-4" />
							</button>
						{/if}
					</div>
					<p class="px-2 text-xs text-ink-muted {failed[file.path] ? 'pb-2' : ''}" role="status">
						{failed[file.path] ?? ""}
					</p>
				</li>
			{/each}
		</ul>
	{:else if sk.visible}
		<SkeletonBusy label={m["artifacts.list.loading"]()}>
			<SkeletonRows count={3} leading rowHeight="3.5rem" />
		</SkeletonBusy>
	{:else if !reading && !store.copiesFailed}
		<div class={s.EMPTY} data-testid="code-artifacts-empty">
			<LucideShapes class={s.EMPTY_ICON} />
			{#if partial}
				<p class={s.EMPTY_TITLE}>{m["code.view.artifacts_partial"]()}</p>
				<p class={s.EMPTY_DETAIL}>{m["code.view.artifacts_partial_detail"]()}</p>
			{:else}
				<p class={s.EMPTY_TITLE}>{m["code.view.artifacts_empty"]()}</p>
				<p class={s.EMPTY_DETAIL}>{m["code.view.artifacts_empty_detail"]()}</p>
			{/if}
		</div>
	{/if}
</div>
