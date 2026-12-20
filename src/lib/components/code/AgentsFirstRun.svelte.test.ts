import { describe, it, expect, vi } from "vitest";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import AgentsFirstRun from "./AgentsFirstRun.svelte";

vi.mock("$env/dynamic/public", () => ({
	env: { PUBLIC_APP_ASSETS: "chatui", PUBLIC_APP_NAME: "chat-ui" },
}));
vi.mock("#lib/codeApi.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/codeApi.ts")>()),
	listDevices: async () => ({ devices: [] }),
}));

describe("the Agents first screen with no computer", () => {
	it("explains what an agent is and offers one step", async () => {
		const screen = await renderWithApp(AgentsFirstRun, {});
		await expect.element(screen.getByText("Agents work on your computer")).toBeVisible();
		await expect.element(screen.getByText(/asks you before anything that matters/)).toBeVisible();
		await expect.element(screen.getByRole("button", { name: "Pair a computer" })).toBeVisible();
	});

	it("opens the pair dialog from the button", async () => {
		const screen = await renderWithApp(
			AgentsFirstRun,
			{},
			{
				page: {
					data: {
						codeOidcIssuerUrl: "https://i.example/r",
						codeGatewayOrigin: "https://g.example",
					},
				},
				publicConfig: { PUBLIC_ORIGIN: "https://chat.example" },
			}
		);
		await screen.getByRole("button", { name: "Pair a computer" }).click();
		await expect.element(screen.getByRole("dialog")).toBeVisible();
	});
});
