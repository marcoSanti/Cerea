import { beforeEach, describe, expect, it, vi } from "vitest";

const findMock = vi.hoisted(() => vi.fn());
vi.mock("#lib/server/database.ts", () => ({ collections: {} }));
vi.mock("#lib/server/config.ts", () => ({ config: {} }));
vi.mock("#lib/server/textGeneration/builtinTools/gatewaySearchTool.ts", () => ({
	findSearchBackends: findMock,
}));

const { cachedSearchModelIds, clearSearchModelCache, resolveWebSearchFor } =
	await import("./config");

beforeEach(() => {
	findMock.mockReset();
	findMock.mockResolvedValue([{ id: "exa", options: null, isDefault: null }]);
	clearSearchModelCache();
});

describe("cachedSearchModelIds", () => {
	it("asks the gateway once per caller within the window", async () => {
		expect(await cachedSearchModelIds("a", 1_000)).toEqual(["exa"]);
		await cachedSearchModelIds("a", 20_000);
		expect(findMock).toHaveBeenCalledTimes(1);
	});

	it("keeps callers apart and asks again after the window", async () => {
		await cachedSearchModelIds("a", 1_000);
		await cachedSearchModelIds("b", 1_000);
		await cachedSearchModelIds("a", 40_000);
		expect(findMock).toHaveBeenCalledTimes(3);
	});
});

describe("resolveWebSearchFor", () => {
	const card = (id: string, isDefault: boolean | null) => ({ id, options: null, isDefault });

	it("names the default of the caller's billing group", async () => {
		findMock.mockResolvedValue([card("exa", false), card("jina", true)]);
		expect(await resolveWebSearchFor("a")).toMatchObject({
			defaultBackend: "jina",
			available: true,
		});
	});

	it("is unavailable where the group is off, whatever else is granted", async () => {
		findMock.mockResolvedValue([card("exa", false)]);
		expect(await resolveWebSearchFor("a")).toMatchObject({
			defaultBackend: null,
			available: false,
		});
	});

	it("needs only a grant on an older gateway", async () => {
		findMock.mockResolvedValue([card("exa", null)]);
		expect(await resolveWebSearchFor("a")).toMatchObject({
			defaultBackend: null,
			available: true,
		});
	});

	it("asks nothing without a token", async () => {
		expect(await resolveWebSearchFor(undefined)).toMatchObject({ backends: [], available: false });
		expect(findMock).not.toHaveBeenCalled();
	});
});
