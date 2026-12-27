<!--
	One connector that runs on one of the user's computers (ADR 0102): its switch, its state, a
	sign-in for an http one that asks. Drawn under its computer in Resources > Connectors; the
	computer's name is the section above, so the card does not repeat it.

	Nothing here is added or edited: the computer's own `mcp.json` defines the connector. The
	sign-in tokens stay on the computer.
-->
<script lang="ts">
	import * as s from "#lib/components/overlay/styles.ts";
	import { m } from "#lib/paraglide/messages.js";
	import { page } from "$app/state";
	import Switch from "#lib/components/Switch.svelte";
	import Rich from "#lib/i18n/Rich.svelte";
	import ServerCardFrame from "./ServerCardFrame.svelte";
	import ConnectorDetailSheet from "./ConnectorDetailSheet.svelte";
	import { localConnectorText } from "#lib/localConnectorText.ts";
	import { startLocalSignIn } from "#lib/localConnectorsApi.ts";
	import { setConnectorEnabled } from "#lib/stores/mcpConnectors.ts";
	import type { McpConnectorView, McpLocalView } from "#lib/types/McpConnector.ts";
	import LucideCircleCheck from "~icons/lucide/circle-check";
	import LucideTriangleAlert from "~icons/lucide/triangle-alert";
	import LucideLogIn from "~icons/lucide/log-in";

	interface Props {
		connector: McpConnectorView;
		local: McpLocalView;
	}
	let { connector, local }: Props = $props();

	const text = $derived(localConnectorText(local));
	let detail = $state(false);
	let busy = $state(false);
	let failure = $state<string | null>(null);

	function setOn(on: boolean) {
		if (connector.enabled === on) return;
		failure = null;
		setConnectorEnabled(connector.key, on).catch((err: unknown) => {
			failure = err instanceof Error ? err.message : m["mcp.connectors.switch_failed"]();
		});
	}

	/** Carries the browser to the provider and back; the computer keeps the tokens. */
	async function signIn() {
		busy = true;
		failure = null;
		try {
			const back = new URL(page.url.href);
			for (const key of ["mcp", "mcpDetail", "mcpConnector"]) back.searchParams.delete(key);
			window.location.href = await startLocalSignIn(connector.id, `${back.pathname}${back.search}`);
		} catch (err) {
			failure = err instanceof Error ? err.message : m["mcp.connectors.error.sign_in_start"]();
			busy = false;
		}
	}
</script>

{#snippet code(text: string)}<code class="font-mono">{text}</code>{/snippet}

{#if detail}
	<ConnectorDetailSheet {connector} onclose={() => (detail = false)} />
{/if}

<ServerCardFrame
	name={text.name}
	description={text.description ??
		m["mcp.connectors.server_description"]({ transport: local.transport })}
	toggleLabel={connector.connected
		? m["mcp.card.toggle_label"]()
		: m["mcp.connectors.unavailable"]()}
	toggleLabelShort={connector.connected
		? m["mcp.card.toggle_label_short"]()
		: m["mcp.connectors.unavailable"]()}
	toggleTitle={connector.connected
		? m["mcp.connectors.on_for_new"]()
		: m["mcp.connectors.unavailable_title"]()}
	testid="local-connector"
	onopen={() => (detail = true)}
>
	{#snippet pills()}
		{#if local.state === "ready"}
			<span data-testid="local-pill" class="{s.PILL} {s.PILL_TONES.good}">
				<LucideCircleCheck class="size-3" />
				{m["mcp.connectors.ready"]()}
			</span>
		{:else}
			<span data-testid="local-pill" class="{s.PILL} {s.PILL_TONES.neutral}">
				<LucideTriangleAlert class="size-3" />
				{local.state === "offline"
					? m["mcp.detail.state.offline"]()
					: local.state === "needs-login"
						? m["mcp.detail.state.needs_login"]()
						: local.state === "disabled"
							? m["mcp.detail.state.disabled"]()
							: m["mcp.detail.state.invalid"]()}
			</span>
		{/if}
		<span class="text-xs text-ink-muted">{local.transport}</span>
		{#if local.allowedTools}
			<span
				class="text-xs text-ink-faint"
				title={m["mcp.connectors.allowed_only"]({ tools: local.allowedTools.join(", ") })}
			>
				{m["mcp.connectors.tools_allowed"]({ count: local.allowedTools.length })}
			</span>
		{/if}
	{/snippet}
	{#snippet toggle()}
		<Switch
			name={`use-connector-${connector.id}`}
			disabled={!connector.connected}
			bind:checked={() => connector.enabled && connector.connected, (on) => setOn(on)}
		/>
	{/snippet}

	<!-- An offline computer says so once, in its own header: not once per connector. -->
	{#if failure}
		<p class="mb-2 text-xs text-danger" role="alert">{failure}</p>
	{/if}

	{#if local.state === "needs-login" && local.transport === "http"}
		<p class="mb-2 rounded-sm bg-sunken px-2 py-1 text-xs wrap-break-word text-ink-muted">
			{m["mcp.connectors.needs_sign_in_local"]({ machine: local.machineName })}
			<span class="text-ink-faint">
				<Rich
					parts={m["mcp.connectors.needs_sign_in_help"].parts({
						command: `galopin connectors login ${local.server}`,
					})}
					tags={{ code }}
				/>
			</span>
		</p>
	{:else if local.state !== "ready" && local.state !== "offline" && local.detail}
		<p
			class="mb-2 line-clamp-3 rounded-sm bg-sunken px-2 py-1 text-xs wrap-break-word text-ink-muted"
		>
			{local.detail}
		</p>
	{/if}

	{#if local.state === "needs-login" && local.transport === "http"}
		<div class="flex flex-wrap gap-1">
			<button
				onclick={() => void signIn()}
				disabled={busy}
				title={m["mcp.connectors.sign_in_local_title"]({ machine: local.machineName })}
				class="flex min-h-8 items-center gap-1.5 rounded-lg bg-accent-solid px-2.5 py-1 text-xs font-medium text-white hover:bg-accent-solid-hover disabled:opacity-50 max-sm:min-h-11"
			>
				<LucideLogIn class="size-3" />
				{m["mcp.connectors.sign_in"]()}
			</button>
		</div>
	{/if}
</ServerCardFrame>
