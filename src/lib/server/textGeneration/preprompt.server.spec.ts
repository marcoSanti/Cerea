import { describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
	current: {
		kind: "server",
		enabled: true,
		promptEngine: "in the person's browser (Pyodide)",
		toolOffered: () => false,
	} as {
		kind: string;
		enabled: boolean;
		promptEngine: string;
		toolOffered: () => boolean;
	},
}));
vi.mock("#lib/server/codeExecution/backend.ts", async (importOriginal) => ({
	// Only the backend is faked; `chatFencesRun` is the real implementation.
	...(await importOriginal<typeof import("#lib/server/codeExecution/backend.ts")>()),
	executionBackend: () => backend.current,
}));

import { resolvePreprompt } from "./preprompt";

/** #593: the system prompt must not send the model to micropip for the server sandbox's execute_code. */
describe("resolvePreprompt per execution engine", () => {
	it("server engine states the preinstalled-packages rule", () => {
		backend.current = {
			kind: "server",
			enabled: true,
			promptEngine: "in the person's browser",
			toolOffered: () => false,
		};
		const prompt = resolvePreprompt({ conversationPreprompt: "x" });
		expect(prompt).toContain("Nothing can be installed there (no micropip, no pip, no network)");
		expect(prompt).not.toContain("Install before importing: ");
		// Server backend with the tool off: fences still run in the browser.
		expect(prompt).toContain("executed automatically in the person's browser");
	});

	it("browser engine keeps the micropip instruction", () => {
		backend.current = {
			kind: "browser",
			enabled: true,
			promptEngine: "in the person's browser",
			toolOffered: () => false,
		};
		const prompt = resolvePreprompt({ conversationPreprompt: "x" });
		expect(prompt).toContain("Install before importing");
		expect(prompt).not.toContain("Nothing can be installed there");
	});

	it("says code blocks only display where execute_code is offered", () => {
		for (const kind of ["browser", "server"]) {
			backend.current = {
				kind,
				enabled: true,
				promptEngine: "in the person's browser",
				toolOffered: () => true,
			};
			const prompt = resolvePreprompt({ conversationPreprompt: "x", supportsTools: true });
			expect(prompt).toContain("only shown, never run");
			expect(prompt).not.toContain("executed automatically");
		}
	});

	it("keeps the auto-run wording on the browser backend with the tool off", () => {
		backend.current = {
			kind: "browser",
			enabled: true,
			promptEngine: "in the person's browser",
			toolOffered: () => false,
		};
		const prompt = resolvePreprompt({ conversationPreprompt: "x" });
		expect(prompt).toContain("executed automatically in the person's browser");
		expect(prompt).not.toContain("only shown, never run");
	});

	it("keeps fences running when the turn has tools off, even with the tool offered deployment-wide", () => {
		for (const kind of ["browser", "server"]) {
			backend.current = {
				kind,
				enabled: true,
				promptEngine: "in the person's browser",
				toolOffered: () => true,
			};
			// Not supported by the model, or switched off by the user for an advertised one.
			for (const input of [
				{},
				{ supportsTools: false },
				{ supportsTools: true, forceTools: false },
			]) {
				const prompt = resolvePreprompt({ conversationPreprompt: "x", ...input });
				expect(prompt).toContain("executed automatically in the person's browser");
				expect(prompt).not.toContain("only shown, never run");
			}
			// The user switching tools on for a model that does not advertise them.
			const forced = resolvePreprompt({ conversationPreprompt: "x", forceTools: true });
			expect(forced).toContain("only shown, never run");
		}
	});
});
