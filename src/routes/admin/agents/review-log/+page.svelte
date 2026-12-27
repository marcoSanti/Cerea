<!--
	The reviewer's log, a level under Agents: a record of what the reviewer decided, not a
	setting. Reached from the Agents screen and from the chat's tool approvals.
-->
<script lang="ts">
	import { goto } from "$app/navigation";
	import { base } from "#lib/utils/base.ts";
	import { m } from "#lib/paraglide/messages.js";
	import AgentReviewLog from "#lib/components/admin/AgentReviewLog.svelte";
	import { offerItem } from "#lib/settings/topicItem.svelte.ts";

	offerItem(() => ({
		title: m["admin.auto.log.title"](),
		close: () => void goto(`${base}/admin/agents`, { replaceState: true }),
	}));
</script>

<svelte:head
	><title>{m["admin.auto.log.title"]()} · {m["admin.layout.section.agents"]()}</title></svelte:head
>

<AgentReviewLog />
