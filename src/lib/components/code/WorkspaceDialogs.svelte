<!--
	What a workspace's menu (`WorkspaceMenuItems`) and its ＋ open: a new session, Rename, a new
	worktree, and Archive with its confirmation. A list mounts one of these per request, outside its
	rows, so a dialog stays when its row moves or goes. The request holds the device and workspace the menu
	was used on, which need not be the ones that are open.

	Each change asks the daemon first and redraws the device's subtree from its answer. A new
	session or worktree is opened; when the workspace that went holds the open address, the user is
	navigated away.
-->
<script module lang="ts">
	import type { CodeDeviceView } from "#lib/codeApi.ts";
	import type { CodeWorkspace } from "#lib/types/CodeAgent.ts";

	export interface WorkspaceRequest {
		kind: "session" | "rename" | "worktree" | "archive";
		device: CodeDeviceView;
		workspace: CodeWorkspace;
	}
</script>

<script lang="ts">
	import { onDestroy } from "svelte";
	import { page } from "$app/state";
	import { goto } from "$app/navigation";
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { archiveWorkspace } from "#lib/codeApi.ts";
	import { codeTreeCache, loadDeviceTree } from "#lib/stores/codeTreeCache.svelte.ts";
	import AgentDialog from "./AgentDialog.svelte";
	import WorkspaceRenameDialog from "./WorkspaceRenameDialog.svelte";
	import WorktreeDialog from "./WorktreeDialog.svelte";
	import CodeConfirmDialog from "./CodeConfirmDialog.svelte";

	interface Props {
		request: WorkspaceRequest;
		onclose: () => void;
	}
	let { request, onclose }: Props = $props();

	// Mounted once per request, and read once: a dialog dismissed while its call ran still acts on
	// the answer, which must go to the workspace it was opened for, not to the next request's.
	// svelte-ignore state_referenced_locally
	const { kind, device, workspace } = request;

	// By then the list may show another dialog, and closing would take that one down.
	let gone = false;
	onDestroy(() => (gone = true));
	function close() {
		if (!gone) onclose();
	}

	// Only on /code does the address name an open workspace or session.
	const onCodePage = $derived(page.route.id === "/code");
	const selectedDeviceId = $derived(onCodePage ? page.url.searchParams.get("device") : null);
	const selectedWorkspaceId = $derived(onCodePage ? page.url.searchParams.get("ws") : null);
	const selectedAgentId = $derived(onCodePage ? page.url.searchParams.get("agent") : null);

	function reloadDevice() {
		// After a mutation: never folded into a read that began before it.
		return loadDeviceTree(device.id, { force: true });
	}

	/** Redraws the device and opens what was just made on it. */
	function openCreated(workspaceId: string, agentId?: string) {
		close();
		void reloadDevice();
		const agent = agentId ? `&agent=${agentId}` : "";
		void goto(`${base}/code?device=${device.id}&ws=${workspaceId}${agent}`, { reset: false });
	}

	/** Whether the open address lives on a workspace that just went: its own row, or one of the
	 * sessions that were archived with it. */
	function addressOnWorkspace(): boolean {
		if (selectedDeviceId !== device.id) return false;
		if (selectedWorkspaceId === workspace.id) return true;
		const agent = codeTreeCache.trees[device.id]?.agents.find((a) => a.id === selectedAgentId);
		return agent?.workspaceId === workspace.id;
	}

	/** Throws on failure: the confirm dialog holds the question open with the daemon's own words. */
	async function handleArchive(removeWorktree: boolean): Promise<void> {
		await archiveWorkspace(device.id, workspace.id, removeWorktree ? { removeWorktree: true } : {});
		if (addressOnWorkspace()) {
			void goto(`${base}/code?device=${device.id}`, { reset: false });
		}
		await reloadDevice();
	}
</script>

{#if kind === "session"}
	<AgentDialog
		deviceId={device.id}
		{workspace}
		onclose={close}
		oncreated={(agent) => openCreated(workspace.id, agent.id)}
	/>
{:else if kind === "rename"}
	<WorkspaceRenameDialog
		deviceId={device.id}
		{workspace}
		onclose={close}
		onrenamed={() => void reloadDevice()}
	/>
{:else if kind === "worktree"}
	<WorktreeDialog
		deviceId={device.id}
		{workspace}
		onclose={close}
		oncreated={(created) => openCreated(created.id)}
	/>
{:else}
	<CodeConfirmDialog
		title={m["code.nav.archive_workspace"]()}
		target={workspace.name}
		message={m["code.nav.archive_workspace_message"]()}
		confirmLabel={m["code.nav.archive_workspace"]()}
		busyLabel={m["code.nav.archiving"]()}
		checkboxLabel={workspace.worktreeOf ? m["code.nav.remove_worktree"]() : undefined}
		onconfirm={handleArchive}
		onclose={close}
	/>
{/if}
