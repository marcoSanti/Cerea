import { beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({
	state: { defaultBackend: null as string | null, available: false },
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
	state.available = false;
});

describe("admin web search", () => {
	it("reports the backend of the administrator's group", async () => {
		state.defaultBackend = "jina";
		state.available = true;
		expect(await (await route.GET(event())).json()).toEqual({ backend: "jina", available: true });
	});

	it("reports web search off for the group", async () => {
		expect(await (await route.GET(event())).json()).toEqual({ backend: null, available: false });
	});

	it("is for administrators, and read only", async () => {
		requireAdminMock.mockRejectedValueOnce(new Error("403"));
		await expect(route.GET(event())).rejects.toThrow("403");
		expect(Object.keys(route)).toEqual(["GET"]);
	});
});
