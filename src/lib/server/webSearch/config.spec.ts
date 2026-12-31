import { beforeEach, describe, expect, it, vi } from "vitest";

const findMock = vi.hoisted(() => vi.fn());
vi.mock("#lib/server/database.ts", () => ({ collections: {} }));
vi.mock("#lib/server/config.ts", () => ({ config: {} }));
vi.mock("#lib/server/textGeneration/builtinTools/gatewaySearchTool.ts", () => ({
	findSearchBackends: findMock,
}));

const { cachedSearchBackends, clearSearchModelCache, resolveWebSearchFor } =
	await import("./config");

beforeEach(() => {
	findMock.mockReset();
	findMock.mockResolvedValue([{ id: "exa", options: null, isDefault: null }]);
	clearSearchModelCache();
});

describe("cachedSearchBackends", () => {
	it("asks the gateway once per caller within the window", async () => {
		expect(await cachedSearchBackends("a", 1_000)).toMatchObject([{ id: "exa" }]);
		await cachedSearchBackends("a", 20_000);
		expect(findMock).toHaveBeenCalledTimes(1);
	});

	it("keeps callers apart and asks again after the window", async () => {
		await cachedSearchBackends("a", 1_000);
		await cachedSearchBackends("b", 1_000);
		await cachedSearchBackends("a", 40_000);
		expect(findMock).toHaveBeenCalledTimes(3);
	});

	it("does not remember a failed listing, but does remember an empty one", async () => {
		findMock.mockResolvedValueOnce(null).mockResolvedValue([]);
		expect(await cachedSearchBackends("a", 1_000)).toBeNull();
		expect(await cachedSearchBackends("a", 2_000)).toEqual([]);
		await cachedSearchBackends("a", 3_000);
		expect(findMock).toHaveBeenCalledTimes(2);
	});
});

describe("resolveWebSearchFor", () => {
	const card = (id: string, isDefault: boolean | null) => ({ id, options: null, isDefault });

	it("names the default of the caller's billing group", async () => {
		findMock.mockResolvedValue([card("exa", false), card("jina", true)]);
		expect(await resolveWebSearchFor("a")).toMatchObject({
			defaultBackend: "jina",
			available: true,
			state: "on",
		});
	});

	it("is unavailable where the group is off, whatever else is granted", async () => {
		findMock.mockResolvedValue([card("exa", false)]);
		expect(await resolveWebSearchFor("a")).toMatchObject({
			defaultBackend: null,
			available: false,
			state: "off",
		});
	});

	it("needs only a grant on an older gateway", async () => {
		findMock.mockResolvedValue([card("exa", null)]);
		expect(await resolveWebSearchFor("a")).toMatchObject({
			defaultBackend: null,
			available: true,
		});
	});

	it("tells an empty listing from a failed one", async () => {
		findMock.mockResolvedValue([]);
		expect(await resolveWebSearchFor("a")).toMatchObject({ state: "none", available: false });
		clearSearchModelCache();
		findMock.mockResolvedValue(null);
		expect(await resolveWebSearchFor("a")).toMatchObject({ state: "unknown", available: false });
	});

	it("asks nothing without a token", async () => {
		expect(await resolveWebSearchFor(undefined)).toMatchObject({ backends: [], available: false });
		expect(findMock).not.toHaveBeenCalled();
	});
});
