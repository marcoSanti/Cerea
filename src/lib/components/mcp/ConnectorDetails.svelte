<!--
	A connector's facts in full: its state and the detail behind it, the transport, the address, a
	computer's `allowedTools` when it sets one, and the tool names. On the connector's own screen in
	Resources.

	Tools come from where each kind keeps them. A local server is listed through
	`GET /api/v3/connectors/detail` (the chat's own cached listing, owner checked on the server); a
	remote connector shows what its last check found, which the connector view already carries.
	Neither is fetched for a server that is not reachable: this says why instead.
-->
<script lang="ts">
	import { m } from "#lib/paraglide/messages.js";
	import { listLocalServerTools } from "#lib/localConnectorsApi.ts";
	import type { McpConnectorView } from "#lib/types/McpConnector.ts";

	interface Props {
		connector: McpConnectorView;
		/** Off where the state is already said above. */
		status?: boolean;
	}

	let { connector, status = true }: Props = $props();

	const local = $derived(connector.local);

	const STATES = {
		get ready() {
			return m["mcp.detail.state.ready_no_auth"]();
		},
		get offline() {
			return m["mcp.detail.state.offline"]();
		},
		get "needs-login"() {
			return m["mcp.detail.state.needs_login"]();
		},
		get disabled() {
			return m["mcp.detail.state.disabled"]();
		},
		get invalid() {
			return m["mcp.detail.state.invalid"]();
		},
	};

	const stateLabel = $derived(
		local
			? STATES[local.state]
			: connector.connected
				? connector.auth === "none"
					? m["mcp.detail.state.ready_no_auth"]()
					: m["mcp.detail.state.connected"]()
				: m["mcp.detail.state.not_signed_in"]()
	);
	const stateDetail = $derived(local ? local.detail : connector.lastError);
	const transport = $derived(local ? local.transport : "http");

	type Listing =
		| { kind: "idle" }
		| { kind: "loading" }
		| { kind: "tools"; tools: { name: string; description?: string }[] }
		| { kind: "error"; reason: string };
	/** What a computer answered; a remote connector carries its own. */
	let asked = $state<Listing>({ kind: "idle" });
	const listing = $derived<Listing>(
		local ? asked : connector.tools ? { kind: "tools", tools: connector.tools } : { kind: "idle" }
	);

	/** The computer's connector to ask, while it can answer. A string: a refreshed list with the
	 * same connector does not ask again. */
	const askable = $derived(local?.state === "ready" && connector.connected ? connector.id : null);
	$effect(() => {
		if (askable === null) {
			asked = { kind: "idle" };
			return;
		}
		asked = { kind: "loading" };
		let live = true;
		listLocalServerTools(askable).then(
			(answer) => {
				if (!live) return;
				asked = answer.error
					? { kind: "error", reason: answer.error }
					: { kind: "tools", tools: answer.tools ?? [] };
			},
			(err) => {
				if (live)
					asked = { kind: "error", reason: err instanceof Error ? err.message : String(err) };
			}
		);
		return () => {
			live = false;
		};
	});

	const row = "grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 text-sm";
	const term = "text-ink-faint";
</script>

<dl class="flex flex-col gap-2">
	{#if status}
		<div class={row}>
			<dt class={term}>{m["mcp.detail.status"]()}</dt>
			<dd class="break-words text-ink">
				{stateLabel}{#if stateDetail}<span class="block text-ink-muted">{stateDetail}</span>{/if}
			</dd>
		</div>
	{/if}
	<div class={row}>
		<dt class={term}>{m["mcp.detail.connection_type"]()}</dt>
		<dd class="text-ink">{transport}</dd>
	</div>
	{#if !local}
		<div class={row}>
			<dt class={term}>{m["mcp.detail.address"]()}</dt>
			<dd class="break-all text-ink">{connector.url}</dd>
		</div>
	{/if}
	{#if local?.allowedTools}
		<div class={row}>
			<dt class={term}>{m["mcp.detail.allowed_tools"]()}</dt>
			<dd class="break-words text-ink">
				{local.allowedTools.join(", ")}
			</dd>
		</div>
	{/if}
</dl>

<h3 class="mt-5 mb-2 text-sm font-medium text-ink-muted">
	{m["mcp.detail.tools"]()}
</h3>
{#if listing.kind === "loading"}
	<p class="text-sm text-ink-muted">{m["mcp.detail.loading_tools"]()}</p>
{:else if listing.kind === "error"}
	<p class="rounded-sm bg-danger-subtle px-2 py-1 text-sm break-words text-danger">
		{m["mcp.detail.tools_error"]({ reason: listing.reason })}
	</p>
{:else if listing.kind === "tools"}
	{#if listing.tools.length === 0}
		<p class="text-sm text-ink-muted">{m["mcp.detail.no_tools"]()}</p>
	{:else}
		<ul class="flex flex-col gap-1.5" aria-label={m["mcp.detail.tools"]()}>
			{#each listing.tools as tool (tool.name)}
				<li class="text-sm break-words">
					<span class="font-mono text-ink">{tool.name}</span>
					{#if tool.description}
						<span class="line-clamp-2 block text-xs text-ink-faint">{tool.description}</span>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
{:else}
	<p class="text-sm text-ink-muted">
		{local
			? m["mcp.detail.tools_when_on"]()
			: connector.manageable
				? m["mcp.detail.not_checked"]()
				: m["mcp.card.tools_not_checked"]()}
	</p>
{/if}
