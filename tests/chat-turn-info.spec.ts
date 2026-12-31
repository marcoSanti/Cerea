/**
 * The info dot under an answer and what it opens: the numbers of the turn and
 * what the gateway's redaction hid. The mock upstream sends `pystino_redaction`
 * on the closing usage chunk when the request asks for the summary, and its
 * `values` only when the request also asks for them.
 */
import { test, expect, E2E_APP_BASE } from "./fixtures.ts";
import type { Page } from "playwright/test";

const REDACTION = {
	applied: true,
	request_id: "req_e2e",
	blocked: false,
	entities: [
		{
			type: "PERSON",
			count: 2,
			mode: "anonymise_restore",
			rule: { id: "r1", name: "Cloud providers", owner: "admin" },
			sources: ["message"],
		},
		{
			type: "IT_FISCAL_CODE",
			count: 1,
			mode: "redact",
			rule: { id: "r2", owner: "user" },
			sources: ["tool_result"],
		},
	],
	values: [{ type: "PERSON", original: "Mario Rossi", placeholder: "<PERSON_1>" }],
};

async function send(page: Page, text: string) {
	await page.getByPlaceholder("Ask anything").fill(text);
	await page.getByRole("button", { name: "Send message" }).click();
}

const chatRequests = async (mockOpenAI: {
	requests(): Promise<
		Array<{ path: string; body: Record<string, unknown>; headers?: Record<string, string> }>
	>;
}) =>
	(await mockOpenAI.requests()).filter(
		(r) => r.path === "/v1/chat/completions" && r.body.stream === true
	);

test("a plain answer has a grey dot with the turn's numbers", async ({ page, mockOpenAI }) => {
	await mockOpenAI.setDefaultScenario({
		content: ["Plain", " answer."],
		chunkDelayMs: 5,
		usage: { prompt_tokens: 120, completion_tokens: 8 },
		cost: "0.0003 USD",
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await send(page, "hello");
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(page.getByText("Plain answer.")).toBeVisible({ timeout: 30_000 });

	const dot = page.getByTestId("turn-info-dot");
	await expect(dot).toHaveAttribute("data-state", "neutral", { timeout: 15_000 });
	await dot.click();
	const panel = page.getByTestId("turn-info-panel");
	await expect(panel).toContainText("120");
	await expect(panel).toContainText("0.0003 USD");
	await expect(page.getByTestId("turn-info-redaction")).toHaveCount(0);
});

test("the cost is read from the gateway by the turn's tag when the overlay opens", async ({
	page,
	mockOpenAI,
}) => {
	await mockOpenAI.setDefaultScenario({
		content: ["Tagged", " answer."],
		chunkDelayMs: 5,
		usage: { prompt_tokens: 40, completion_tokens: 6 },
		tagCost: "0.0125",
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await send(page, "hello");
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(page.getByText("Tagged answer.")).toBeVisible({ timeout: 30_000 });

	const request = (await chatRequests(mockOpenAI)).at(-1);
	expect(request?.headers?.["x-pystino-tag"]).toMatch(/^turn:[0-9a-f]{24}:[0-9a-f-]{36}$/);

	await page.getByTestId("turn-info-dot").click();
	await expect(page.getByTestId("turn-info-cost")).toContainText("0.0125", { timeout: 15_000 });
	await expect(page.getByTestId("turn-info-cost")).toContainText("€");

	// Stored on the message: a reload shows it without asking again.
	await page.reload();
	await page.getByTestId("turn-info-dot").click();
	await expect(page.getByTestId("turn-info-cost")).toContainText("0.0125", { timeout: 15_000 });
});

test("a gateway with nothing settled leaves the cost as a dash", async ({ page, mockOpenAI }) => {
	await mockOpenAI.setDefaultScenario({
		content: ["Untracked", " answer."],
		chunkDelayMs: 5,
		usage: { prompt_tokens: 40, completion_tokens: 6 },
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await send(page, "hello");
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(page.getByText("Untracked answer.")).toBeVisible({ timeout: 30_000 });
	await page.getByTestId("turn-info-dot").click();
	// The server asks twice, 2 s apart, before it gives up.
	await expect(page.getByTestId("turn-info-cost")).toHaveText("—", { timeout: 15_000 });
});

test("@smoke redaction turns the dot yellow, lists the hidden values, and survives a reload", async ({
	page,
	mockOpenAI,
}) => {
	await mockOpenAI.setDefaultScenario({
		content: ["Dear", " Mario."],
		chunkDelayMs: 5,
		usage: { prompt_tokens: 50, completion_tokens: 4 },
		redaction: REDACTION,
	});

	// The summary and the values are asked for, shown, and kept with the chat.
	await page.goto(`${E2E_APP_BASE}/`);
	await send(page, "write to Mario Rossi");
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(page.getByText("Dear Mario.")).toBeVisible({ timeout: 30_000 });
	const dot = page.getByTestId("turn-info-dot");
	await expect(dot).toHaveAttribute("data-state", "applied", { timeout: 15_000 });
	await expect(dot).toHaveAttribute("aria-label", /values were hidden/);
	await dot.click();
	await expect(page.getByTestId("turn-info-summary")).toContainText(
		"2 names (admin rule “Cloud providers”)"
	);
	await expect(page.getByTestId("turn-info-summary")).toContainText("1 fiscal code (your rule)");
	await expect(page.getByTestId("turn-info-values")).toContainText("Mario Rossi → name");
	const first = (await chatRequests(mockOpenAI)).at(-1);
	expect(first?.headers?.["x-pystino-redaction-summary"]).toBe("1");
	expect(first?.headers?.["x-pystino-redaction-values"]).toBe("1");

	await page.reload();
	await page.getByTestId("turn-info-dot").click();
	await expect(page.getByTestId("turn-info-values")).toContainText("Mario Rossi → name");
});

test("a refused request turns the dot red", async ({ page, mockOpenAI }) => {
	await mockOpenAI.setDefaultScenario({
		content: ["Sorry."],
		chunkDelayMs: 5,
		redaction: {
			...REDACTION,
			blocked: true,
			entities: [{ ...REDACTION.entities[0], mode: "block" }],
		},
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await send(page, "hello");
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(page.getByText("Sorry.")).toBeVisible({ timeout: 30_000 });
	const dot = page.getByTestId("turn-info-dot");
	await expect(dot).toHaveAttribute("data-state", "blocked", { timeout: 15_000 });
	await expect(dot).toHaveAttribute("aria-label", /refused/);
});
