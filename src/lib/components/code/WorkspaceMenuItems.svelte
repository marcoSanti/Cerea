<!--
	What a workspace's ⋯ menu offers, for every row that is a workspace: in the Computers tree and
	on the Computers page. It only asks; `WorkspaceDialogs`, mounted once by the list that owns the
	row, does the rest.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { DropdownMenu } from "bits-ui";
	import LucideSquareTerminal from "~icons/lucide/square-terminal";
	import LucidePencil from "~icons/lucide/pencil";
	import LucideGitBranch from "~icons/lucide/git-branch";
	import LucideTrash2 from "~icons/lucide/trash-2";
	import { MENU_ITEM } from "./RowMenu.svelte";
	import type { WorkspaceRequest } from "./WorkspaceDialogs.svelte";
	import type { CodeDeviceView } from "#lib/codeApi.ts";
	import type { CodeWorkspace } from "#lib/types/CodeAgent.ts";

	interface Props {
		device: CodeDeviceView;
		workspace: CodeWorkspace;
		onrequest: (request: WorkspaceRequest) => void;
	}
	let { device, workspace, onrequest }: Props = $props();
</script>

<DropdownMenu.Group>
	<DropdownMenu.GroupHeading
		class="px-2 pt-1 pb-1.5 text-xs break-all text-ink-faint select-text"
		data-testid="workspace-path"
	>
		{workspace.path || workspace.name}
	</DropdownMenu.GroupHeading>
</DropdownMenu.Group>
<DropdownMenu.Item
	class={MENU_ITEM}
	onSelect={() => onrequest({ kind: "session", device, workspace })}
>
	<LucideSquareTerminal class="size-4 opacity-90 dark:opacity-80" />
	{m["code.nav.new_session"]()}
</DropdownMenu.Item>
<DropdownMenu.Item
	class={MENU_ITEM}
	onSelect={() => onrequest({ kind: "rename", device, workspace })}
>
	<LucidePencil class="size-4 opacity-90 dark:opacity-80" />
	{m["code.nav.rename"]()}
</DropdownMenu.Item>
{#if workspace.isGitRepo}
	<!-- Only a git repo can be branched into a worktree; a plain directory workspace has no repo
	     to run `git worktree add` against. -->
	<DropdownMenu.Item
		class={MENU_ITEM}
		onSelect={() => onrequest({ kind: "worktree", device, workspace })}
	>
		<LucideGitBranch class="size-4 opacity-90 dark:opacity-80" />
		{m["code.nav.new_worktree"]()}
	</DropdownMenu.Item>
{/if}
<DropdownMenu.Item
	class={MENU_ITEM}
	onSelect={() => onrequest({ kind: "archive", device, workspace })}
>
	<LucideTrash2 class="size-4 opacity-90 dark:opacity-80" />
	{m["code.nav.archive"]()}
</DropdownMenu.Item>
