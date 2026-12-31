/** The default reader, set under Models with the knowledge pipeline's own storage. */
import DocumentReaderSection from "./DocumentReaderSection.svelte";
import Knowledge from "../../../routes/admin/knowledge/+page.svelte";
import { renderScreen } from "#lib/components/__tests__/settingsScreen.ts";
import { unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import { adminMenu, loadAdminMenu } from "#lib/settings/adminMenu.ts";
import { adminSettings, resetAdminSettings } from "#lib/settings/adminSettings.svelte.ts";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

const calls: { url: string; init?: RequestInit }[] = [];

const status = {
	extractor_model: "vendor/scan-reader",
	extractor_source: "stored",
	available_extractor_models: [
		{ id: "vendor/scan-reader", local: false },
		{ id: "markitdown", local: true },
	],
	bases: [],
	history: [],
	available_embedding_models: [],
	embedding_model: null,
	passage_prefix: "",
	query_prefix: "",
	chunk_chars: 1200,
	chunk_overlap: 150,
	propagation_seconds: 0,
	source: "console",
	detail: null,
	ready: true,
};

function stub(state: Record<string, unknown> = status) {
	calls.length = 0;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(input), init });
			return Response.json(
				init?.method === "PUT" ? { ...state, ...JSON.parse(String(init.body)) } : state
			);
		})
	);
}

afterEach(async () => {
	await unmountRendered();
	resetAdminSettings();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("the default reader", () => {
	it("is chosen on its own screen and saved to its own route", async () => {
		stub();
		await renderScreen(DocumentReaderSection);
		const select = page.getByTestId("knowledge-reader");
		await expect.element(select).toHaveValue("vendor/scan-reader");
		await select.selectOptions("markitdown");
		await vi.waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT");
		expect(put?.url).toContain("/api/v2/admin/document-reader");
		expect(JSON.parse(String(put?.init?.body))).toEqual({ extractor_model: "markitdown" });
		expect(document.body.textContent).toContain("Choose a reader that handles scans");
	});

	it("is read-only when the environment sets it", async () => {
		stub({ ...status, extractor_source: "env" });
		await renderScreen(DocumentReaderSection);
		await expect.element(page.getByText("CHAT_OCR_MODEL")).toBeVisible();
		expect(document.querySelector("select")).toBeNull();
	});

	it("is a row under Models with its value, with the knowledge pipeline on or off", async () => {
		stub();
		// The menu reads the reader alone, not the whole knowledge status.
		loadAdminMenu();
		await vi.waitFor(() =>
			expect(calls.some((c) => c.url.includes("/admin/document-reader"))).toBe(true)
		);
		expect(calls.some((c) => c.url.includes("/admin/knowledge"))).toBe(false);
		resetAdminSettings();
		await adminSettings().reader.load();
		const rows = (knowledge: boolean) => adminMenu({ knowledge }).flatMap((group) => group.topics);
		expect(rows(true).find((row) => row.key === "document-reader")).toMatchObject({
			href: "/admin/assistant/document-reader",
			value: "scan-reader",
		});
		expect(rows(false).some((row) => row.key === "document-reader")).toBe(true);
	});

	it("is a link, not a control, on the Knowledge screen", async () => {
		stub();
		await renderScreen(Knowledge);
		const link = page.getByRole("link", { name: "Default reader" });
		await expect.element(link).toHaveAttribute("href", "/admin/assistant/document-reader");
		expect(document.getElementById("knowledge-reader")).toBeNull();
	});
});
