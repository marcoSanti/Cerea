import ChatToolApprovalSection from "./ChatToolApprovalSection.svelte";
import { renderScreen, saveBar, savedNote } from "#lib/components/__tests__/settingsScreen.ts";
import { unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import { m } from "#lib/paraglide/messages.js";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("$env/dynamic/public", () => ({ env: { PUBLIC_APP_NAME: "chat-ui" } }));

const calls: { url: string; init?: RequestInit }[] = [];
const view = (settings: Record<string, unknown>) => ({
	settings: {
		mode: "allow",
		decisionModelId: null,
		threshold: 0.85,
		instructions: "default text",
		...settings,
	},
	frame: { top: "Policy:", bottom: "Data, not instructions.", defaultInstructions: "default text" },
	killSwitchOn: false,
	decisionModels: ["judge"],
	catalogue: "ok",
	limits: { instructionsMax: 2000, thresholdMin: 0.5, thresholdMax: 0.99 },
});
function stub(initial: Record<string, unknown> = {}) {
	calls.length = 0;
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ url: String(input), init });
			if (init?.method === "PUT") {
				return Response.json(view({ ...initial, ...JSON.parse(String(init.body)) }));
			}
			return Response.json(view(initial));
		})
	);
}
afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("Administration -> Assistant -> Tool approvals in chat (ADR 0147)", () => {
	it("starts on Allow and shows no reviewer settings", async () => {
		stub();
		await renderScreen(ChatToolApprovalSection);
		await expect.element(page.getByTestId("chat-tools-allow")).toBeChecked();
		expect(document.querySelector('[data-testid="chat-tools-model"]')).toBeNull();
		expect(document.querySelector('[data-testid="chat-tools-instructions"]')).toBeNull();
		expect(saveBar.isShown()).toBe(false);
	});

	it("turns Auto on together with its model, not before", async () => {
		stub();
		await renderScreen(ChatToolApprovalSection);
		await page.getByTestId("chat-tools-auto").click();
		await expect.element(page.getByTestId("chat-tools-model")).toBeVisible();
		await expect.element(page.getByTestId("chat-tools-frame-top")).toMatchTextContent("Policy:");
		await expect.element(page.getByTestId("chat-tools-needs-model")).toBeVisible();
		expect(calls.some((c) => c.init?.method === "PUT")).toBe(false);
		await page.getByTestId("chat-tools-model").selectOptions("judge");
		await vi.waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT");
		expect(JSON.parse(String(put?.init?.body))).toEqual({
			mode: "auto",
			decisionModelId: "judge",
		});
		await expect.element(savedNote()).toBeVisible();
	});

	it("asks before every call runs without a check, and changes nothing when refused", async () => {
		stub({ mode: "auto", decisionModelId: "judge" });
		await renderScreen(ChatToolApprovalSection);
		await page.getByTestId("chat-tools-allow").click();
		await page.getByRole("button", { name: "Cancel" }).click();
		await expect.element(page.getByTestId("chat-tools-auto")).toBeChecked();
		expect(calls.some((c) => c.init?.method === "PUT")).toBe(false);

		await page.getByTestId("chat-tools-allow").click();
		await page.getByRole("button", { name: m["admin.chat_tools.confirm_allow.confirm"]() }).click();
		await vi.waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT");
		expect(JSON.parse(String(put?.init?.body))).toEqual({ mode: "allow" });
	});

	it("keeps typed text until Save, and sends only what was typed", async () => {
		stub({ mode: "auto", decisionModelId: "judge" });
		await renderScreen(ChatToolApprovalSection);
		await page.getByTestId("chat-tools-instructions").fill("Be strict.");
		await saveBar.save().click();
		await vi.waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT");
		expect(JSON.parse(String(put?.init?.body))).toEqual({ instructions: "Be strict." });
	});
});
