<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { usePublicConfig } from "#lib/utils/PublicConfig.svelte.ts";
	import ConnectorsSection from "./ConnectorsSection.svelte";
	import { refreshConnectors } from "#lib/stores/mcpConnectors.ts";
	import { allMcpServers, refreshMcpServers, healthCheckServer } from "#lib/stores/mcpServers.ts";
	import LucideRefreshCw from "~icons/lucide/refresh-cw";
	import * as s from "#lib/components/overlay/styles.ts";
	import { offerOpenConnector, openConnector } from "#lib/settings/openConnector.svelte.ts";

	const publicConfig = usePublicConfig();

	let isRefreshing = $state(false);

	offerOpenConnector();

	async function handleRefresh() {
		if (isRefreshing) return;
		isRefreshing = true;
		try {
			await Promise.all([refreshMcpServers(), refreshConnectors()]);
			// After refreshing the list, re-run health checks for all known servers
			const servers = $allMcpServers;
			await Promise.allSettled(servers.map((s) => healthCheckServer(s)));
		} finally {
			isRefreshing = false;
		}
	}
</script>

<!-- Resources > Remote connectors. -->
<div class={s.EMBEDDED}>
	<div class={s.PANEL}>
		{#if !openConnector.current}
			<div class="mb-6 flex items-start justify-between gap-3">
				<p class="text-sm text-ink-muted">
					{m["mcp.manager.intro"]({ name: publicConfig.PUBLIC_APP_NAME })}
				</p>
				<button onclick={handleRefresh} disabled={isRefreshing} class="{s.SECONDARY} shrink-0">
					<LucideRefreshCw class="size-4 {isRefreshing ? 'animate-spin' : ''}" />
					{isRefreshing ? m["mcp.manager.refreshing"]() : m["mcp.manager.refresh"]()}
				</button>
			</div>
		{/if}
		<div class="space-y-5">
			<!-- Connectors: remote servers with OAuth or a server-side token
			     (ADR 0064). The way a person brings their own server — the
			     user-added custom-server form this dialog used to carry is gone,
			     because a second credential path beside connectors was the
			     redundancy. The deployment's own servers (the `.env` base list and
			     the administrator's connectors) sit in one group inside it. -->
			<ConnectorsSection />
		</div>
	</div>
</div>
