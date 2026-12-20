/** On a phone the mic, stop, send and its chevron are one pinned group, and the pill row stops short of it. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { writable } from "svelte/store";
import { page as browserPage } from "vitest/browser";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import AgentComposer from "./AgentComposer.svelte";

vi.mock("$env/dynamic/public", () => ({
	env: { PUBLIC_APP_ASSETS: "chatui", PUBLIC_APP_NAME: "chat-ui" },
}));
vi.mock("#lib/codeApi.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/codeApi.ts")>()),
	listAgentCommands: async () => ({ commands: [] }),
	getAgentGatewayUsage: async () => ({ available: false }),
}));

beforeEach(() => {
	for (let i = localStorage.length - 1; i >= 0; i--) {
		const key = localStorage.key(i);
		if (key?.startsWith("cerea:composer-draft:")) localStorage.removeItem(key);
	}
});
afterEach(() => {
	document.body.innerHTML = "";
});

function mount(running: boolean, transcriptionEnabled: boolean) {
	const store = writable({ directPaste: false });
	return renderWithApp(
		AgentComposer,
		{
			deviceId: "d1",
			agentId: "a1",
			agent: {
				id: "a1",
				workspaceId: "w1",
				title: "Build it",
				provider: "opencode",
				state: running ? "running" : "idle",
				updatedAt: "2026-10-03T00:00:00Z",
				modeId: null,
				modelId: null,
				permissionMode: "ask",
			},
			running,
			steerSupported: true,
			onsend: async () => {},
			onstop: async () => true,
			onchanged: () => {},
		},
		{
			page: { data: { transcriptionEnabled } },
			context: new Map<unknown, unknown>([["settings", { subscribe: store.subscribe }]]),
		}
	);
}

const rect = (el: Element) => el.getBoundingClientRect();
const overlap = (a: Element, b: Element) => {
	const x = rect(a);
	const y = rect(b);
	return x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
};
const q = (label: string) => document.querySelector(`button[aria-label="${label}"]`);

const states = [
	{ name: "idle", running: false, mic: false },
	{ name: "running", running: true, mic: false },
	{ name: "running with mic", running: true, mic: true },
	{ name: "idle with mic", running: false, mic: true },
] as const;

for (const width of [412, 360]) {
	describe(`AgentComposer pinned controls at ${width}px`, () => {
		for (const s of states) {
			it(`${s.name}: nothing overlaps and the pills stop short of the group`, async () => {
				await browserPage.viewport(width, 800);
				await mount(s.running, s.mic);
				await expect
					.poll(() => document.querySelector('[data-testid="composer-cluster"]'))
					.toBeTruthy();
				const cluster = document.querySelector('[data-testid="composer-cluster"]');
				if (!cluster) throw new Error("no pinned cluster");
				const buttons = [
					q("Start voice recording"),
					document.querySelector("button.stop-generating-btn"),
					q("Send message"),
					q("More ways to send"),
				].filter((b): b is Element => !!b);
				expect(buttons.length).toBe(1 + (s.running ? 2 : 0) + (s.mic ? 1 : 0));
				for (let i = 0; i < buttons.length; i++)
					for (let j = i + 1; j < buttons.length; j++)
						expect(overlap(buttons[i], buttons[j]), `${i} vs ${j}`).toBe(false);
				// Every control stays inside the form.
				const form = document.querySelector("form");
				if (!form) throw new Error("no form");
				for (const b of buttons) {
					expect(rect(b).left).toBeGreaterThanOrEqual(rect(form).left);
					expect(rect(b).right).toBeLessThanOrEqual(rect(form).right);
				}
				// The pills sit in a horizontally scrolling box; it must end before the group
				// begins (a pill scrolled out of it is clipped, never under the group).
				const allow = [...document.querySelectorAll("form button")].find(
					(el) => el.textContent?.trim() === "Allow"
				);
				expect(allow, "the Allow pill renders").toBeTruthy();
				let scroller: Element | null = allow?.parentElement ?? null;
				while (scroller && getComputedStyle(scroller).overflowX !== "auto")
					scroller = scroller.parentElement;
				expect(scroller, "the pill row scrolls").toBeTruthy();
				expect(rect(scroller as Element).right).toBeLessThanOrEqual(rect(cluster).left);
			});
		}
	});
}
