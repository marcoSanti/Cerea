import { m } from "#lib/paraglide/messages.js";
import { PLAYWRIGHT_BROWSER_SERVER } from "#lib/types/LocalConnectors.ts";
import type { McpLocalView } from "#lib/types/McpConnector.ts";

/** What a connector on a user's computer is called, and what is said of it, where its computer is named beside it. */
export function localConnectorText(local: McpLocalView): { name: string; description?: string } {
	return local.server === PLAYWRIGHT_BROWSER_SERVER
		? { name: m["mcp.local.browser.name"](), description: m["mcp.local.browser.description"]() }
		: { name: local.server, description: local.description };
}
