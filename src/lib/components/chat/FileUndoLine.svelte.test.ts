/** The line under a call that replaced a file of the user's computer, inside the real tool row. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-svelte";
import { page } from "vitest/browser";
import ToolUpdate from "./ToolUpdate.svelte";
import { undoneChanges } from "#lib/stores/undoneChanges.svelte.ts";
import { MessageToolUpdateType, MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { ToolResultStatus } from "#lib/types/Tool.ts";

const app = vi.hoisted(() => ({
	page: {
		data: {} as { undoneChanges?: string[] },
		url: new URL("http://localhost/conversation/c1"),
		params: { id: "c1" },
		route: { id: "/conversation/[id]" },
	},
}));
vi.mock("$app/state", () => app);

afterEach(() => {
	vi.restoreAllMocks();
	undoneChanges.clear();
	app.page.data = {};
	app.page.route.id = "/conversation/[id]";
});

const ID = "0123456789abcdef0123456789abcdef";
const PATH = "/home/u/Documents/report.docx";
const call = { name: "write_file", parameters: { path: PATH } };
const tool = [
	{ type: MessageUpdateType.Tool, subtype: MessageToolUpdateType.Call, uuid: "1", call },
	{
		type: MessageUpdateType.Tool,
		subtype: MessageToolUpdateType.Result,
		uuid: "1",
		result: {
			status: ToolResultStatus.Success,
			call,
			outputs: [{ text: "Wrote" }],
			display: true,
			undo: { id: ID, path: PATH },
		},
	},
];

const answers = (status: number, body: unknown) =>
	vi
		.spyOn(window, "fetch")
		.mockImplementation(async () => new Response(JSON.stringify(body), { status }));

const mount = (showRow = true) => render(ToolUpdate, { tool, showRow } as never);
const button = () => page.getByRole("button", { name: "Undo", exact: true });

describe("the Undo line", () => {
	it("stays when the row is folded away, asks the server and says it is undone", async () => {
		const fetch = answers(200, { ok: true });
		await mount(false);
		await expect.element(page.getByText("Replaced report.docx")).toHaveAttribute("title", PATH);
		await button().click();
		await expect.element(page.getByText("Undone: the earlier version is back")).toBeVisible();
		expect(button().query()).toBeNull();
		expect(String(fetch.mock.calls[0][0])).toContain("/conversation/c1/undo-change");
		expect(JSON.parse(fetch.mock.calls[0][1]?.body as string)).toEqual({ id: ID });
	});

	it("says why nothing was undone, and lets an unreachable computer be tried again", async () => {
		answers(503, { ok: false, reason: "offline" });
		await mount();
		await button().click();
		await expect.element(page.getByText(/could not be reached/)).toHaveAttribute("role", "alert");
		await expect.element(button()).toBeEnabled();
	});

	it("says when the shared folder is not there, and can be tried again", async () => {
		answers(404, { ok: false, reason: "missing" });
		await mount();
		await button().click();
		await expect.element(page.getByText(/folder was not found/)).toHaveAttribute("role", "alert");
		await expect.element(button()).toBeEnabled();
	});

	it("drops the button once the copy is gone", async () => {
		answers(410, { ok: false, reason: "gone" });
		await mount();
		await button().click();
		await expect.element(page.getByText(/no longer kept/)).toHaveAttribute("role", "alert");
		expect(button().query()).toBeNull();
	});

	it("reads an undo made before a reload", async () => {
		app.page.data = { undoneChanges: [ID] };
		await mount();
		await expect.element(page.getByText("Undone: the earlier version is back")).toBeVisible();
	});

	it("is not shown away from the chat's own page", async () => {
		app.page.route.id = "/code";
		await mount();
		expect(page.getByTestId("file-undo").query()).toBeNull();
	});
});
