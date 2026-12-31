import { beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({
	state: { defaultBackend: null as string | null, state: "off" },
}));
const requireAdminMock = vi.hoisted(() => vi.fn(async () => ({ isAdmin: true })));

vi.mock("#lib/server/admin.ts", () => ({ requireAdmin: requireAdminMock }));
vi.mock("#lib/server/webSearch/config.ts", () => ({
	resolveWebSearchFor: async () => ({ ...state, backends: [] }),
}));

import * as route from "./+server";

const event = () => ({ locals: { token: "t" } }) as unknown as Parameters<typeof route.GET>[0];

beforeEach(() => {
	vi.clearAllMocks();
	state.defaultBackend = null;
	state.state = "off";
});

describe("admin web search", () => {
	it("reports the backend of the administrator's group", async () => {
		state.defaultBackend = "jina";
		state.state = "on";
		expect(await (await route.GET(event())).json()).toEqual({ state: "on", backend: "jina" });
	});

	it.each(["off", "none", "unknown"])("reports %s", async (value) => {
		state.state = value;
		expect(await (await route.GET(event())).json()).toEqual({ state: value, backend: null });
	});

	it("is for administrators, and read only", async () => {
		requireAdminMock.mockRejectedValueOnce(new Error("403"));
		await expect(route.GET(event())).rejects.toThrow("403");
		expect(Object.keys(route)).toEqual(["GET"]);
	});
});
