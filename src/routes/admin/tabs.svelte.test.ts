/**
 * The list Administration is navigated by, and the console link as a small button at the end of
 * its title row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import Layout from "./+layout.svelte";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";

vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

const admin = { signedIn: true, identity: { email: "a@b.c", isAdmin: true } };

beforeEach(async () => {
	await page.viewport(1440, 900);
});
afterEach(() => {
	document.body.innerHTML = "";
});

const rows = () =>
	[...document.querySelectorAll('nav[aria-label] a[href^="/admin/"]')].map((a) =>
		a.getAttribute("href")?.slice("/admin/".length)
	);

describe("Administration's list", () => {
	it("has a row per screen, in order, each at its own address", async () => {
		await renderWithApp(Layout, { data: admin, children: (() => {}) as never } as never, {
			page: { url: "http://localhost:3000/admin/web", data: {} },
		});
		await expect.element(page.getByRole("link", { name: "Web" })).toBeVisible();
		expect(rows()).toEqual([
			"assistant/instructions",
			"assistant/sub-agents",
			"assistant/chat-tool-approval",
			"assistant/code-mode",
			"assistant/compaction",
			"assistant/browser",
			"assistant/starters",
			"assistant/titles",
			"assistant/hidden-models",
			"assistant/document-reader",
			"assistant/voice",
			"assistant/images",
			"assistant/slides",
			"knowledge",
			"web",
			"connectors",
			"skills",
			"agents",
			"storage",
			"shared-links",
			"services",
		]);
		await expect
			.element(page.getByRole("link", { name: "Web" }))
			.toHaveAttribute("aria-current", "page");
	});

	it("drops Knowledge, but not the default reader, when the pipeline is off", async () => {
		await renderWithApp(Layout, { data: admin, children: (() => {}) as never } as never, {
			page: { url: "http://localhost:3000/admin/web", data: { knowledgeEnabled: false } },
		});
		await expect.element(page.getByRole("link", { name: "Web" })).toBeVisible();
		expect(rows()).toHaveLength(20);
		expect(rows()).toContain("assistant/document-reader");
		expect(rows()).not.toContain("knowledge");
	});

	it("offers the console as a button named by the full sentence, only when enabled", async () => {
		await renderWithApp(Layout, { data: admin, children: (() => {}) as never } as never, {
			page: { url: "http://localhost:3000/admin/web", data: { consoleEnabled: true } },
		});
		const link = page.getByRole("link", {
			name: "Manage providers, models, limits and users in the console",
		});
		await expect.element(link).toMatchTextContent("Console");
		await expect.element(link).toHaveAttribute("href", "/console");
		document.body.innerHTML = "";

		await renderWithApp(Layout, { data: admin, children: (() => {}) as never } as never, {
			page: { url: "http://localhost:3000/admin/web", data: {} },
		});
		await expect.element(page.getByRole("link", { name: "Web" })).toBeVisible();
		expect(document.querySelector('a[href="/console"]')).toBeNull();
	});
});
