/** An ask that nothing waits for any more: its card settles instead of staying, answerable by nobody. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithApp, unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import { firstQuestionFor } from "#lib/stores/pendingQuestion.ts";
import { get } from "svelte/store";
import AskQuestion from "./AskQuestion.svelte";
import ChatMessage from "./ChatMessage.svelte";

afterEach(async () => {
	await unmountRendered();
	vi.unstubAllGlobals();
});

const CHAT = "0123456789abcdef01234567";
const refuse = (status: number, code: string) =>
	vi.stubGlobal(
		"fetch",
		async () =>
			new Response(JSON.stringify({ status, code, title: code, detail: code }), { status })
	);

const question = (elicitationId: string) => ({
	elicitationId,
	source: "assistant",
	server: "",
	mode: "form",
	message: "Which database?",
	fields: [
		{
			kind: "select",
			name: "q1",
			title: "Database",
			description: "Which database?",
			required: true,
			multiple: false,
			allowOther: true,
			options: [{ value: "Postgres", label: "Postgres" }],
		},
	],
});
const approval = (elicitationId: string) => ({
	elicitationId,
	server: "Probe",
	mode: "form",
	message: "Run it?",
	toolApproval: { tool: "show_time", args: {} },
});
const ask = (request: unknown) => ({ type: "elicitation", subtype: "request", request });
const state = (name: string) => ({ type: "turnState", state: name, serverNow: 1 });
const mount = (updates: unknown[], more: { message?: object; props?: object } = {}) =>
	renderWithApp(
		ChatMessage,
		{
			message: {
				id: "m1",
				from: "assistant",
				content: "",
				children: [],
				updates,
				...more.message,
			},
			loading: false,
			isLast: true,
			readOnly: false,
			...more.props,
		} as never,
		{ page: { params: { id: CHAT } } }
	);
const waiting = () => get(firstQuestionFor(CHAT))?.request.elicitationId;
const button = (el: HTMLElement, label: string) =>
	[...el.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim().startsWith(label));

describe("a reply that has ended", () => {
	it("keeps its question over the composer while it waits", async () => {
		await mount([ask(question("q-open")), state("awaiting_input")]);
		await vi.waitFor(() => expect(waiting()).toBe("q-open"));
	});

	it.each([
		["stopped", [state("awaiting_input")], { interrupted: true }, "Cancelled with the reply"],
		["failed", [state("awaiting_input"), state("failed")], {}, "Cancelled with the reply"],
		["done without it", [state("awaiting_input"), state("done")], {}, "No longer asked"],
	])("%s: its question is settled", async (_, states, message, label) => {
		const view = await mount([ask(question("q-over")), ...states], { message });
		await expect.element(view.getByText(label)).toBeVisible();
		expect(waiting()).toBeUndefined();
	});

	it("takes the buttons off an approval it left open", async () => {
		const view = await mount([ask(approval("a-over")), state("failed")]);
		await expect.element(view.getByText("Cancelled with the response")).toBeVisible();
		expect(button(view.baseElement as HTMLElement, "Allow once")).toBeUndefined();
	});

	it("leaves a coding session's approval, which can outlive the turn", async () => {
		const view = await mount([ask(approval("a-agent")), state("done")], {
			props: { onanswerElicitation: async () => ({ ok: true }) },
		});
		await expect.element(view.getByText("Allow once")).toBeVisible();
	});
});

describe("an answer the server refuses because nothing waits for it", () => {
	it.each([
		[409, "no_longer_waiting", "Send"],
		[409, "already_answered", "Skip"],
		[404, "not_found", "Skip"],
	])("%s %s: %s closes the question for good", async (status, code, label) => {
		refuse(status, code);
		const id = `q-${code}`;
		const onclosed = vi.fn();
		const message = await mount([ask(question(id)), state("awaiting_input")]);
		await vi.waitFor(() => expect(waiting()).toBe(id));
		const card = await renderWithApp(AskQuestion, {
			conversationId: CHAT,
			request: question(id),
			onclosed,
			draftKey: "box",
		} as never);
		button(card.baseElement as HTMLElement, "Postgres")?.click();
		await vi.waitFor(() =>
			expect(card.baseElement.querySelector('[aria-pressed="true"]')).not.toBeNull()
		);
		button(card.baseElement as HTMLElement, label)?.click();

		await expect.element(message.getByText("No longer asked")).toBeVisible();
		expect(waiting()).toBeUndefined();
		if (label === "Send") expect(onclosed).toHaveBeenCalledWith("Which database?\nPostgres", "box");
		else expect(onclosed).not.toHaveBeenCalled();
	});

	it("keeps the question when the answer could not be sent", async () => {
		refuse(503, "unavailable");
		await mount([ask(question("q-retry")), state("awaiting_input")]);
		const card = await renderWithApp(AskQuestion, {
			conversationId: CHAT,
			request: question("q-retry"),
		} as never);
		button(card.baseElement as HTMLElement, "Skip")?.click();
		await expect.element(card.getByText("unavailable")).toBeVisible();
		expect(waiting()).toBe("q-retry");
	});

	it("settles an approval", async () => {
		refuse(409, "no_longer_waiting");
		const view = await mount([ask(approval("a-late")), state("awaiting_input")]);
		await view.getByText("Allow once").click();
		await expect.element(view.getByText("Stopped waiting")).toBeVisible();
	});
});
