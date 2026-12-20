import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, setMock, infoMock } = vi.hoisted(() => ({
	state: { stored: "" as string, managerOn: "true", admin: true },
	setMock: vi.fn(),
	infoMock: vi.fn(),
}));

vi.mock("#lib/server/admin.ts", () => ({
	requireAdmin: vi.fn(async () => {
		if (!state.admin) throw Object.assign(new Error("forbidden"), { status: 403 });
		return { email: "admin@example.org", isAdmin: true };
	}),
}));
vi.mock("#lib/server/logger.ts", () => ({
	logger: { debug: vi.fn(), info: infoMock, warn: vi.fn(), error: vi.fn() },
}));
vi.mock("#lib/server/config.ts", () => ({
	config: new Proxy(
		{
			set: async (key: string, value: string) => {
				setMock(key, value);
				if (key === "CHAT_CODE_MODE") state.stored = value;
			},
		} as Record<string, unknown>,
		{
			get(target, key: string) {
				if (key === "set") return target[key];
				if (key === "ENABLE_CONFIG_MANAGER") return state.managerOn;
				if (key === "CHAT_CODE_MODE") return state.stored;
				return undefined;
			},
		}
	),
}));

import { GET, PATCH } from "./+server";
import { codeModeSwitchOn } from "#lib/server/codeMode.ts";

const get = () => ({ locals: { token: "t" } }) as unknown as Parameters<typeof GET>[0];
const patch = (body: unknown) =>
	({
		locals: { token: "t" },
		request: new Request("http://localhost/api/v2/admin/code-mode", {
			method: "PATCH",
			body: JSON.stringify(body),
		}),
	}) as unknown as Parameters<typeof PATCH>[0];

beforeEach(() => {
	vi.clearAllMocks();
	state.stored = "";
	state.managerOn = "true";
	state.admin = true;
});

describe("the code mode switch", () => {
	it("is on when nothing was ever set", async () => {
		expect(codeModeSwitchOn()).toBe(true);
		expect(await (await GET(get())).json()).toEqual({ enabled: true, configurable: true });
	});

	it("is on for any value but an explicit false", () => {
		state.stored = "true";
		expect(codeModeSwitchOn()).toBe(true);
		state.stored = "banana";
		expect(codeModeSwitchOn()).toBe(true);
	});

	it("turns off, and the server then reads it as off", async () => {
		const body = await (await PATCH(patch({ enabled: false }))).json();
		expect(setMock).toHaveBeenCalledWith("CHAT_CODE_MODE", "false");
		expect(body).toEqual({ enabled: false });
		expect(codeModeSwitchOn()).toBe(false);
	});

	it("turns back on", async () => {
		state.stored = "false";
		await PATCH(patch({ enabled: true }));
		expect(setMock).toHaveBeenCalledWith("CHAT_CODE_MODE", "true");
		expect(codeModeSwitchOn()).toBe(true);
	});

	it("logs who changed it and from what", async () => {
		await PATCH(patch({ enabled: false }));
		expect(infoMock).toHaveBeenCalledWith(
			{ from: true, to: false, admin: "admin@example.org" },
			"code_mode_changed"
		);
	});

	it("refuses a value that is not a boolean", async () => {
		await expect(PATCH(patch({ enabled: "no" }))).rejects.toMatchObject({ status: 400 });
		await expect(PATCH(patch({}))).rejects.toMatchObject({ status: 400 });
		expect(setMock).not.toHaveBeenCalled();
	});

	it("refuses to read or write for somebody who is not an administrator", async () => {
		state.admin = false;
		await expect(PATCH(patch({ enabled: false }))).rejects.toMatchObject({ status: 403 });
		await expect(GET(get())).rejects.toMatchObject({ status: 403 });
		expect(setMock).not.toHaveBeenCalled();
	});

	it("says so when configuration is environment-only", async () => {
		state.managerOn = "false";
		await expect(PATCH(patch({ enabled: false }))).rejects.toMatchObject({ status: 409 });
		expect(setMock).not.toHaveBeenCalled();
	});
});
