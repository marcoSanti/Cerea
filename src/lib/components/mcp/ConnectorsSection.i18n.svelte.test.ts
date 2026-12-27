/**
 * The connectors screen in the `en-XA` pseudo-locale: every word on it comes
 * from the catalogue, so none can be left behind by a translation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MCPServerManager from "./MCPServerManager.svelte";
import type { McpConnectorView } from "#lib/types/McpConnector.ts";
import { connectors } from "#lib/stores/mcpConnectors.ts";
import { allMcpServers } from "#lib/stores/mcpServers.ts";
import { m } from "#lib/paraglide/messages.js";
import { renderWithApp } from "../__tests__/renderWithApp";
import { openRow } from "#lib/components/__tests__/openRow.ts";
import { openConnector } from "#lib/settings/openConnector.svelte.ts";
import { connectorListing, LIST_URL } from "../__tests__/connectorListing";
import { unbracketedWords, useEnglish, usePseudoLocale } from "../__tests__/enXaManage";

vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

const base = {
	enabled: true,
	url: "https://one.test/mcp",
	auth: "oauth" as const,
	manageable: true,
	connected: false,
	canAuthorize: true,
	updatedAt: new Date().toISOString(),
};
const LIST: McpConnectorView[] = [
	{ ...base, id: "c1", key: "connector:c1", name: "Mine", scope: "user" },
	{
		...base,
		id: "c2",
		key: "connector:c2",
		name: "Shared",
		scope: "deployment",
		manageable: false,
		mode: "on",
	},
	{
		...base,
		id: "c3",
		key: "connector:c3",
		name: "Linked",
		scope: "user",
		auth: "token",
		connected: true,
	},
];

describe("Connectors, in the pseudo-locale", () => {
	beforeEach(() => {
		openConnector.close();
		connectors.set([]);
		allMcpServers.set([]);
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
				String(input).includes(LIST_URL) && (init?.method ?? "GET") === "GET"
					? connectorListing(LIST)
					: Response.json({})
			)
		);
		usePseudoLocale();
	});
	afterEach(() => {
		useEnglish();
		vi.unstubAllGlobals();
	});

	it("renders every word from the catalogue", async () => {
		const screen = await renderWithApp(MCPServerManager);
		const heading = m["mcp.connectors.yours"]({ count: 2 }, { locale: "en-XA" });
		expect(heading).toMatch(/^\[.+\]$/);
		await expect.element(screen.getByText(heading)).toBeVisible();

		// Names and addresses are data, not words of ours.
		const DATA = [/^(Mine|Shared|Linked|one\.test|http)$/, /^https?:/];
		expect(unbracketedWords(DATA)).toEqual([]);
		for (const { name } of LIST) {
			await openRow(name);
			expect(document.querySelector('[data-testid="connector-screen"]'), name).not.toBeNull();
			expect(unbracketedWords(DATA), name).toEqual([]);
			openConnector.close();
		}
	});
});
