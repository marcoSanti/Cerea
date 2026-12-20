import ChatToolApprovalSection from "./ChatToolApprovalSection.svelte";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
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
			if (init?.method === "PUT") return Response.json(view(JSON.parse(String(init.body))));
			return Response.json(view(initial));
		})
	);
}
afterEach(() => {
	vi.unstubAllGlobals();
	document.body.innerHTML = "";
});

describe("Administration -> Assistant -> Tool approvals in chat (ADR 0147)", () => {
	it("starts on Allow and shows no reviewer settings", async () => {
		stub();
		await renderWithApp(ChatToolApprovalSection, {});
		await expect.element(page.getByTestId("chat-tools-allow")).toBeChecked();
		expect(document.querySelector('[data-testid="chat-tools-model"]')).toBeNull();
		expect(document.querySelector('[data-testid="chat-tools-instructions"]')).toBeNull();
		await expect.element(page.getByTestId("chat-tools-save")).toBeDisabled();
	});

	it("shows the model, threshold and policy for Auto, and saves them", async () => {
		stub();
		await renderWithApp(ChatToolApprovalSection, {});
		await page.getByTestId("chat-tools-auto").click();
		await expect.element(page.getByTestId("chat-tools-model")).toBeVisible();
		await expect.element(page.getByTestId("chat-tools-frame-top")).toMatchTextContent("Policy:");
		await page.getByTestId("chat-tools-model").selectOptions("judge");
		await page.getByTestId("chat-tools-save").click();
		await vi.waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT");
		expect(JSON.parse(String(put?.init?.body))).toEqual({
			mode: "auto",
			decisionModelId: "judge",
			threshold: 0.85,
			instructions: "default text",
		});
		await expect.element(page.getByText("Saved.")).toBeVisible();
	});
});
