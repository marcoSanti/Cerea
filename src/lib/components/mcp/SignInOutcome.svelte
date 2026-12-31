<!--
	What a connector sign-in came back with: its callback sends the browser to the screen it began
	on with `?mcp=connected|failed`, so that a user who has just approved a consent screen is told
	it worked rather than having to infer it from a pill.
-->
<script lang="ts">
	import { page } from "$app/state";
	import { m } from "#lib/paraglide/messages.js";

	let { class: className = "" }: { class?: string } = $props();

	const outcome = $derived(page.url.searchParams.get("mcp"));
	const detail = $derived(page.url.searchParams.get("mcpDetail"));

	/** What a failed callback tells the user, by the short code it came back with. */
	function failureMessage(code: string | null): string {
		switch (code) {
			case "declined":
				return m["mcp.connectors.outcome.declined"]();
			case "expired":
				return m["mcp.connectors.outcome.expired"]();
			case "offline":
				return m["mcp.connectors.outcome.offline"]();
			case "machine":
				return m["mcp.connectors.outcome.machine"]();
			case "refused":
				return m["mcp.connectors.outcome.refused"]();
			case "wrong-user":
				return m["mcp.connectors.outcome.wrong_user"]();
			case "no-session":
				return m["mcp.connectors.outcome.signed_out"]();
			default:
				// Anyone can write the address: only a short code is repeated, never a sentence.
				return code && /^[a-z0-9_-]{1,40}$/i.test(code)
					? m["mcp.connectors.outcome.incomplete_detail"]({ detail: code })
					: m["mcp.connectors.outcome.incomplete"]();
		}
	}
</script>

{#if outcome === "connected"}
	<p
		class="rounded-lg bg-ok-subtle px-3 py-2 text-xs text-ok {className}"
		data-testid="sign-in-outcome"
	>
		{m["mcp.connectors.outcome_connected"]()}
	</p>
{:else if outcome === "failed"}
	<p
		class="rounded-lg border border-danger/25 bg-danger-subtle px-3 py-2 text-xs text-danger {className}"
		data-testid="sign-in-outcome"
	>
		{failureMessage(detail)}
	</p>
{/if}
