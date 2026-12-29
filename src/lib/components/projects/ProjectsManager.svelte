<!--
	The list of projects, as the `/projects` page.

	It used to be an overlay with three views (list, form, detail) and was the
	only way to edit a project. A project is a page now (`ProjectPage`), so this
	is only the list: each row is a link to that page, and "New project" is a
	link to `/projects/new`. The sidebar tree is still where people mostly get
	to a project; this is for whoever arrives from a link, or wants all of them
	with their counts.

	Loads in `onMount`: this renders as a page, and a page body runs on the
	server, where a relative fetch has no origin.
-->
<script lang="ts">
	import { delayedLoading } from "#lib/utils/delayedLoading.svelte.ts";
	import SkeletonBusy from "#lib/components/skeleton/SkeletonBusy.svelte";
	import SkeletonCard from "#lib/components/skeleton/SkeletonCard.svelte";
	import { onMount } from "svelte";
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import Rich from "#lib/i18n/Rich.svelte";
	import { page } from "$app/state";
	import { deleteProject, listProjects, type Project } from "#lib/utils/projectsApi.ts";
	import { accountSentence } from "#lib/utils/accountSentence.ts";
	import ItemRow, { ROWS } from "#lib/components/settings/ItemRow.svelte";
	import LearnMore from "#lib/components/settings/LearnMore.svelte";
	import * as s from "#lib/components/overlay/styles.ts";
	import LucidePlus from "~icons/lucide/plus";
	import LucideFolderOpen from "~icons/lucide/folder-open";
	import LucideListChecks from "~icons/lucide/list-checks";
	import LucideTrash2 from "~icons/lucide/trash-2";
	import BulkDeleteModal from "#lib/components/BulkDeleteModal.svelte";
	import SelectionBar from "#lib/components/SelectionBar.svelte";
	import { projectsDeleted } from "#lib/stores/chatSync.ts";
	import { useConversationsStore } from "#lib/stores/conversations.svelte.ts";
	import { useNotificationsStore } from "#lib/stores/notifications.svelte.ts";
	import type { SessionsDecision } from "#lib/stores/startedSessions.svelte.ts";

	const knowledgeOn = $derived(
		(page.data as { knowledgeEnabled?: boolean }).knowledgeEnabled !== false
	);

	let projects = $state<Project[]>([]);
	let loading = $state(true);
	const sk = delayedLoading(() => loading);
	let failure = $state<string | null>(null);

	const toasts = useNotificationsStore();

	/**
	 * Selecting several projects to delete them at once. Only the projects the
	 * person created can be deleted, so a shared one has no checkbox. The same
	 * request as the project page's Delete, one per project.
	 */
	let selecting = $state(false);
	let selected = $state<Record<string, true>>({});
	let confirmingDelete = $state(false);
	const selectedIds = $derived(Object.keys(selected));
	const ownedProjects = $derived(projects.filter((project) => project.role === "owner"));

	function stopSelecting() {
		selecting = false;
		selected = {};
	}
	function toggle(id: string) {
		if (selected[id]) {
			selected = Object.fromEntries(
				Object.entries(selected).filter(([key]) => key !== id)
			) as Record<string, true>;
		} else selected = { ...selected, [id]: true };
	}

	const convsStore = useConversationsStore();

	async function deleteSelected(keepChats: boolean, sessions: SessionsDecision) {
		const done: string[] = [];
		const failed: string[] = [];
		for (const id of selectedIds) {
			try {
				await deleteProject(id, keepChats, sessions.agents);
				done.push(id);
			} catch {
				failed.push(id);
			}
		}
		projectsDeleted(convsStore, done, keepChats);
		if (done.length > 0) sessions.deleted(done);
		if (done.length > 0) {
			const gone = new Set(done);
			projects = projects.filter((project) => !gone.has(project.id));
			toasts?.pushMessage(m["select.projects.deleted"]({ count: done.length }));
		}
		selected = Object.fromEntries(failed.map((id) => [id, true as const]));
		if (failed.length > 0) {
			toasts?.pushMessage(m["select.projects.failed"]({ count: failed.length }), "error");
		} else {
			stopSelecting();
		}
	}

	onMount(async () => {
		try {
			projects = await listProjects();
		} catch (err) {
			const withStatus = (status: number) => m["projects.manager.error_status"]({ status });
			failure = accountSentence(
				err,
				m["projects.manager.load_failed"](),
				() => withStatus(401),
				withStatus
			);
		} finally {
			loading = false;
		}
	});
</script>

{#snippet strong(text: string)}<strong>{text}</strong>{/snippet}

{#if confirmingDelete}
	<BulkDeleteModal
		title={m["select.projects.delete_title"]({ count: selectedIds.length })}
		body={m["select.projects.delete_body"]({ count: selectedIds.length })}
		checkbox={selectedIds.length > 1
			? m["select.projects.keep_chats"]()
			: m["projects.delete.keep_chats"]()}
		projectIds={selectedIds}
		onclose={() => (confirmingDelete = false)}
		ondelete={deleteSelected}
	/>
{/if}

<div class={s.PAGE_FRAME}>
	<header class="flex flex-col gap-1">
		<h1 class={s.PAGE_TITLE}>{m["projects.manager.title"]()}</h1>
		<p class={s.SUBTITLE}>{m["projects.manager.subtitle"]()}</p>
	</header>

	<div class="scrollbar-custom min-h-0 flex-1 overflow-y-auto">
		{#if failure}
			<p class="{s.ERROR} mb-4">{failure}</p>
		{/if}

		{#if selecting}
			<div class="mb-4">
				<SelectionBar
					count={selectedIds.length}
					total={ownedProjects.length}
					onall={() =>
						(selected = Object.fromEntries(ownedProjects.map((p) => [p.id, true as const])))}
					onnone={() => (selected = {})}
					oncancel={stopSelecting}
				>
					<button
						type="button"
						class={s.SECONDARY}
						disabled={selectedIds.length === 0}
						data-testid="projects-bulk-delete"
						onclick={() => (confirmingDelete = true)}
					>
						<LucideTrash2 class="size-4" />
						{m["app.delete"]()}
					</button>
				</SelectionBar>
			</div>
		{/if}

		<div class={s.STACK}>
			{#if sk.visible}
				<SkeletonBusy region="projects" label={m["projects.manager.loading"]()}>
					<SkeletonCard count={3} />
				</SkeletonBusy>
			{:else if loading}
				<!-- inside the delay: nothing yet -->
			{:else if projects.length === 0}
				<div class={s.EMPTY}>
					<LucideFolderOpen class={s.EMPTY_ICON} />
					<p class={s.EMPTY_TITLE}>{m["projects.manager.empty.title"]()}</p>
					<p class={s.EMPTY_DETAIL}>{m["projects.manager.empty.detail"]()}</p>
					<a href="{base}/projects/new" class={s.PRIMARY}>
						<LucidePlus class="size-4" />
						{m["projects.manager.empty.create"]()}
					</a>
				</div>
			{:else}
				<div>
					<div class="mb-3 flex flex-wrap items-center justify-between gap-3">
						<h2 class="font-medium text-ink">
							{m["projects.manager.list_heading"]({ count: projects.length })}
						</h2>
						<div class="flex items-center gap-2">
							{#if ownedProjects.length > 0 && !selecting}
								<button
									type="button"
									class={s.SECONDARY}
									data-testid="projects-select"
									onclick={() => (selecting = true)}
								>
									<LucideListChecks class="size-4" />
									{m["select.start"]()}
								</button>
							{/if}
							<!-- With no project the empty state below offers it, once. -->
							{#if projects.length > 0}
								<a href="{base}/projects/new" class={s.PRIMARY}>
									<LucidePlus class="size-4" />
									{m["projects.manager.new"]()}
								</a>
							{/if}
						</div>
					</div>
					<ul class={ROWS}>
						{#each projects as project (project.id)}
							{#snippet check()}
								<input
									type="checkbox"
									class="size-4"
									checked={!!selected[project.id]}
									onchange={() => toggle(project.id)}
									aria-label={m["select.row"]({ title: project.name })}
									data-testid="projects-row-check"
								/>
							{/snippet}
							<ItemRow
								title={project.name}
								detail={project.description}
								facts={[
									m["projects.manager.chats"]({ count: project.conversationCount }),
									knowledgeOn &&
										project.knowledgeBaseIds.length > 0 &&
										m["projects.manager.bases"]({ count: project.knowledgeBaseIds.length }),
									project.role !== "owner" && m["projects.manager.shared_with_you"](),
								]}
								icon={LucideFolderOpen}
								start={selecting && project.role === "owner" ? check : undefined}
								testid="project-row"
								href="{base}/projects/{project.id}"
								onclick={(event) => {
									if (!selecting) return;
									event.preventDefault();
									if (project.role === "owner") toggle(project.id);
								}}
							/>
						{/each}
					</ul>
				</div>
			{/if}

			<LearnMore>
				<p>{m["projects.manager.tips.instructions"]()}</p>
				<p>{m["projects.manager.tips.shared"]()}</p>
				<p>
					<Rich parts={m["projects.manager.tips.knowledge"].parts({})} tags={{ strong }} />
				</p>
				<p>{m["projects.manager.tips.delete"]()}</p>
			</LearnMore>
		</div>
	</div>
</div>
