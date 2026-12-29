<!--
	What a workspace's menu (`WorkspaceMenuItems`) and its ＋ open: a new session, Rename, a new
	worktree, and Archive with its confirmation. A list mounts ONE of these, outside its rows, so a
	dialog stays when its row moves or goes. The request holds the device and workspace the menu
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
		request: WorkspaceRequest | null;
		onclose: () => void;
	}
	let { request, onclose }: Props = $props();

	// Only on /code does the address name an open workspace or session.
	const onCodePage = $derived(page.route.id === "/code");
	const selectedDeviceId = $derived(onCodePage ? page.url.searchParams.get("device") : null);
	const selectedWorkspaceId = $derived(onCodePage ? page.url.searchParams.get("ws") : null);
	const selectedAgentId = $derived(onCodePage ? page.url.searchParams.get("agent") : null);

	function reloadDevice(deviceId: string) {
		// After a mutation: never folded into a read that began before it.
		return loadDeviceTree(deviceId, { force: true });
	}

	/** Closes, redraws the device and opens what was just made. Callers read `request` into the
	 * arguments first: closing clears it. */
	function openCreated(deviceId: string, workspaceId: string, agentId?: string) {
		onclose();
		void reloadDevice(deviceId);
		const agent = agentId ? `&agent=${agentId}` : "";
		void goto(`${base}/code?device=${deviceId}&ws=${workspaceId}${agent}`, { reset: false });
	}

	/** Whether the open address lives on a workspace that just went: its own row, or one of the
	 * sessions that were archived with it. */
	function addressOnWorkspace(deviceId: string, workspaceId: string): boolean {
		if (selectedDeviceId !== deviceId) return false;
		if (selectedWorkspaceId === workspaceId) return true;
		const agent = codeTreeCache.trees[deviceId]?.agents.find((a) => a.id === selectedAgentId);
		return agent?.workspaceId === workspaceId;
	}

	/** Throws on failure: the confirm dialog holds the question open with the daemon's own words. */
	async function handleArchive(
		{ device, workspace }: WorkspaceRequest,
		removeWorktree: boolean
	): Promise<void> {
		await archiveWorkspace(device.id, workspace.id, removeWorktree ? { removeWorktree: true } : {});
		if (addressOnWorkspace(device.id, workspace.id)) {
			void goto(`${base}/code?device=${device.id}`, { reset: false });
		}
		await reloadDevice(device.id);
	}
</script>

{#if request?.kind === "session"}
	<AgentDialog
		deviceId={request.device.id}
		workspace={request.workspace}
		{onclose}
		oncreated={(agent) => {
			if (request) openCreated(request.device.id, request.workspace.id, agent.id);
		}}
	/>
{:else if request?.kind === "rename"}
	<WorkspaceRenameDialog
		deviceId={request.device.id}
		workspace={request.workspace}
		{onclose}
		onrenamed={() => {
			const deviceId = request?.device.id;
			onclose();
			if (deviceId) void reloadDevice(deviceId);
		}}
	/>
{:else if request?.kind === "worktree"}
	<WorktreeDialog
		deviceId={request.device.id}
		workspace={request.workspace}
		{onclose}
		oncreated={(workspace) => {
			if (request) openCreated(request.device.id, workspace.id);
		}}
	/>
{:else if request?.kind === "archive"}
	<CodeConfirmDialog
		title={m["code.nav.archive_workspace"]()}
		target={request.workspace.name}
		message={m["code.nav.archive_workspace_message"]()}
		confirmLabel={m["code.nav.archive_workspace"]()}
		busyLabel={m["code.nav.archiving"]()}
		checkboxLabel={request.workspace.worktreeOf ? m["code.nav.remove_worktree"]() : undefined}
		onconfirm={async (removeWorktree) => {
			if (request) await handleArchive(request, removeWorktree);
		}}
		{onclose}
	/>
{/if}
