import { describe, expect, it } from "vitest";
import { removeComputerText } from "#lib/code/removeComputerText.ts";

const text = (over: Partial<Parameters<typeof removeComputerText>[0]>) =>
	removeComputerText({ agents: "never", connectors: true, desktopApp: false, ...over });

describe("what removing a computer ends", () => {
	it("names the sessions of a computer with agents, and what an offline one still runs", () => {
		expect(text({ agents: "on" })).toContain("if it is offline, when it next connects");
		expect(text({})).not.toContain("sessions");
	});

	it("names the sessions kept on a computer switched off for agents", () => {
		expect(text({ agents: "off" })).toContain("sessions kept on it can no longer be opened");
	});

	it("says nothing of connectors to a user who has none", () => {
		expect(text({ agents: "on", connectors: false })).not.toContain("connectors");
	});

	it("says it is the desktop app, and where to connect it again", () => {
		const app = text({ desktopApp: true });
		expect(app).toContain("This is the Cerea desktop app");
		expect(app).toContain("connect it again in the app");
		expect(text({})).not.toContain("the app");
	});
});
