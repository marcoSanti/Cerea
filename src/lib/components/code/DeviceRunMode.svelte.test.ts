import { describe, it, expect, afterEach } from "vitest";
import { page } from "vitest/browser";
import { renderWithApp, unmountRendered } from "#lib/components/__tests__/renderWithApp.ts";
import DeviceRunMode from "./DeviceRunMode.svelte";
import DeviceRunModeDialog from "./DeviceRunModeDialog.svelte";
import { knownRunMode } from "#lib/galopinRunMode.ts";
import type { CodeDeviceView } from "#lib/server/codeDevices.ts";

afterEach(async () => await unmountRendered());

function device(over: Partial<CodeDeviceView> = {}): CodeDeviceView {
	return {
		id: "d1",
		name: "box",
		status: "paired",
		backends: [],
		policy: {},
		credentialState: "ok",
		online: true,
		createdAt: new Date(),
		...over,
	} as CodeDeviceView;
}

describe("DeviceRunMode", () => {
	it.each([
		["service", "service", "Runs as a service"],
		["system_service", "service", "Runs as a system service"],
		["terminal", "terminal", "Runs in a terminal"],
		["mac_app", "retired app", "Runs under the retired Cerea connector"],
		["docker", "container", "Runs in a container"],
	])(
		"shows %s as a short label whose accessible name says what it means",
		async (mode, short, full) => {
			await renderWithApp(DeviceRunMode, { device: device({ agentRunMode: mode }) });
			const el = page.getByTestId("device-run-mode");
			await expect.element(el).toMatchTextContent(short);
			expect(el.element().textContent).toContain(full); // sr-only full text
			expect(el.element().getAttribute("title")).toBe(full);
			expect(el.element().querySelector("details")).toBeNull();
			expect(el.element().getAttribute("data-mode")).toBe(mode);
		}
	);

	it.each([
		["service", "galopin service uninstall"],
		["system_service", "sudo systemctl stop galopin"],
		["terminal", "galopin service install"],
		["mac_app", "Install the Cerea desktop app"],
		["docker", "docker stop"],
	])("the %s guidance is in the dialog opened from the menu", async (mode, hint) => {
		await renderWithApp(DeviceRunModeDialog, {
			device: device({ agentRunMode: mode }),
			onclose: () => {},
		});
		const help = page.getByTestId("device-run-mode-help");
		expect(help.element().textContent).toContain(hint);
	});

	it("shows nothing for an older galopin or a word it does not know", async () => {
		await renderWithApp(DeviceRunMode, { device: device() });
		expect(document.querySelector("[data-testid=device-run-mode]")).toBeNull();
		await unmountRendered();
		await renderWithApp(DeviceRunMode, { device: device({ agentRunMode: "kubernetes" }) });
		expect(document.querySelector("[data-testid=device-run-mode]")).toBeNull();
	});

	it("knows exactly the five words galopin reports", () => {
		expect(
			["service", "terminal", "mac_app", "docker", "x", null, undefined].map(knownRunMode)
		).toEqual(["service", "terminal", "mac_app", "docker", null, null, null]);
	});
});
