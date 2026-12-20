import { describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({
	current: { kind: "server", enabled: true, promptEngine: "in the person's browser (Pyodide)" } as {
		kind: string;
		enabled: boolean;
		promptEngine: string;
		toolOffered?: () => boolean;
	},
}));
vi.mock("#lib/server/codeExecution/backend.ts", () => ({
	executionBackend: () => backend.current,
	// The real derivation: fences run only on the browser backend with the tool not offered.
	chatFencesRun: (b: { kind: string; toolOffered?: () => boolean }) =>
		b.kind === "browser" && !b.toolOffered?.(),
}));

import { resolvePreprompt } from "./preprompt";

/** #593: the system prompt must not send the model to micropip for the server sandbox's execute_code. */
describe("resolvePreprompt per execution engine", () => {
	it("server engine states the preinstalled-packages rule", () => {
		backend.current = { kind: "server", enabled: true, promptEngine: "in the person's browser" };
		const prompt = resolvePreprompt({ conversationPreprompt: "x" });
		expect(prompt).toContain("Nothing can be installed there (no micropip, no pip, no network)");
		expect(prompt).not.toContain("Install before importing: ");
	});

	it("browser engine keeps the micropip instruction", () => {
		backend.current = { kind: "browser", enabled: true, promptEngine: "in the person's browser" };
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
			const prompt = resolvePreprompt({ conversationPreprompt: "x" });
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
});
