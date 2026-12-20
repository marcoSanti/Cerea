import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ exec: "", tool: "", usable: false, known: true }));
const warn = vi.hoisted(() => vi.fn());

vi.mock("./sandboxHealth", () => ({
	sandboxUsable: () => state.usable,
	sandboxHealthKnown: () => state.known,
	probeSandboxHealth: async () => state.usable,
	sandboxHealthyNow: async () => state.usable,
	sandboxLimits: () => null,
}));
vi.mock("#lib/server/sandbox/boot.ts", () => ({
	sandboxSettings: () => ({
		config: { mode: "local", url: "http://m", token: "t", tlsInsecure: false },
		mode: "local",
		problems: [],
	}),
}));
vi.mock("#lib/server/logger.ts", () => ({
	logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("#lib/server/config.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("#lib/server/config.ts")>();
	return {
		...actual,
		get config() {
			return new Proxy(actual.config, {
				get(target, prop, receiver) {
					if (prop === "CHAT_CODE_EXECUTION") return state.exec;
					if (prop === "CHAT_CODE_TOOL_ENABLED") return state.tool;
					return Reflect.get(target, prop, receiver);
				},
			});
		},
	};
});

import {
	chatFencesRun,
	executionBackend,
	parseExecutionSetting,
	resetExecutionBackendWarning,
} from "./backend";
import {
	codeResumeResultText,
	createExecuteCodeBuiltin,
} from "#lib/server/textGeneration/builtinTools/executeCodeTool.ts";
import type { ParkedCall } from "#lib/types/ParkedCall.ts";
import { resolvePreprompt } from "#lib/server/textGeneration/preprompt.ts";

beforeEach(() => {
	state.exec = "";
	state.tool = "true";
	state.usable = false;
	state.known = true;
	warn.mockClear();
	resetExecutionBackendWarning();
});

describe("chat fences run", () => {
	it("on the browser backend only with the execute_code tool not offered", () => {
		state.exec = "";
		state.tool = "";
		expect(chatFencesRun()).toBe(true);
		state.tool = "true";
		expect(chatFencesRun()).toBe(false);
	});

	it("on the server backend only with the tool not offered, and never when code is off", () => {
		state.usable = true;
		state.exec = "server";
		state.tool = "true";
		expect(chatFencesRun()).toBe(false);
		state.tool = "";
		expect(chatFencesRun()).toBe(true);
		state.exec = "off";
		expect(chatFencesRun()).toBe(false);
	});

	it("follows the browser fallback of an unhealthy server sandbox", () => {
		state.exec = "server";
		state.usable = false;
		state.tool = "";
		expect(chatFencesRun()).toBe(true);
		state.tool = "true";
		expect(chatFencesRun()).toBe(false);
	});
});

describe("execution backend configuration", () => {
	it("parses the setting, reading unknown values as the default", () => {
		expect(parseExecutionSetting(undefined)).toBe("browser");
		expect(parseExecutionSetting("")).toBe("browser");
		expect(parseExecutionSetting(" Browser ")).toBe("browser");
		expect(parseExecutionSetting("off")).toBe("off");
		expect(parseExecutionSetting("server")).toBe("server");
		expect(parseExecutionSetting("nonsense")).toBe("browser");
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("is the browser backend by default, with the tool gated by the older flag", () => {
		expect(executionBackend().kind).toBe("browser");
		expect(createExecuteCodeBuiltin()).toHaveLength(1);
		state.tool = "";
		expect(executionBackend().kind).toBe("browser");
		expect(createExecuteCodeBuiltin()).toHaveLength(0);
	});

	it("off removes the tool and the prompt's execution wording", () => {
		state.exec = "off";
		expect(executionBackend().enabled).toBe(false);
		expect(createExecuteCodeBuiltin()).toHaveLength(0);
		const prompt = resolvePreprompt({}) ?? "";
		expect(prompt).toContain("Python cannot be run in this app");
		expect(prompt).not.toContain("Pyodide");
	});

	it("server falls back to the browser, logged once, when sandboxes are off or unhealthy", () => {
		state.exec = "server";
		expect(executionBackend().kind).toBe("browser");
		expect(executionBackend().kind).toBe("browser");
		expect(createExecuteCodeBuiltin()).toHaveLength(1);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toContain("sandbox manager is off or not answering");
	});

	it("does not call a not-yet-answered start-up probe a fallback (C200)", () => {
		state.exec = "server";
		state.known = false;
		expect(executionBackend().kind).toBe("browser");
		expect(warn).not.toHaveBeenCalled();
	});

	it("server is the server backend while the manager answers, and falls back again when it stops", () => {
		state.exec = "server";
		state.usable = true;
		expect(executionBackend().kind).toBe("server");
		expect(createExecuteCodeBuiltin()).toHaveLength(1);
		expect(warn).not.toHaveBeenCalled();
		state.usable = false;
		expect(executionBackend().kind).toBe("browser");
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("describes the tool for the engine that runs it, with the same name and arguments", () => {
		const browser = createExecuteCodeBuiltin()[0].definition.function;
		state.exec = "server";
		state.usable = true;
		const server = createExecuteCodeBuiltin()[0].definition.function;
		expect(server.name).toBe(browser.name);
		expect(server.parameters).toEqual(browser.parameters);
		expect(browser.description).toContain("browser sandbox");
		expect(server.description).toContain("server");
		expect(server.description).toContain("NO network");
		expect(server.description).not.toContain("micropip");
	});

	it("words the result for a server run, with the restart notice", () => {
		const park = {
			parkedCallId: "p",
			outcome: {
				ok: true,
				stdout: "1\n",
				stderr: "",
				files: [],
				engine: "server",
				notice: "The server sandbox was restarted since your last call",
			},
		} as unknown as ParkedCall;
		const text = codeResumeResultText(park, false);
		expect(text).toContain("Execution finished in the server sandbox.");
		expect(text).toContain("NOTE: The server sandbox was restarted");
		expect(text).not.toContain("browser");
		const silent = codeResumeResultText(
			{ parkedCallId: "p", reason: "code execution in a server sandbox" } as unknown as ParkedCall,
			false
		);
		expect(silent).toContain("The server sandbox gave no answer");
	});

	it("the browser backend names its engine in the prompt", () => {
		expect(resolvePreprompt({}) ?? "").toContain("in the person's browser (Pyodide");
	});
});
