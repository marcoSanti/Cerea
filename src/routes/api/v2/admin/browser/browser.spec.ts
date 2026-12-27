/** The browser use admin route: admin only, validated, and stored in the chat's config. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state, setMock } = vi.hoisted(() => ({
	state: { admin: true, manager: "true", store: {} as Record<string, string> },
	setMock: vi.fn(),
}));

vi.mock("#lib/server/admin.ts", () => ({
	requireAdmin: vi.fn(async () => {
		if (!state.admin) throw Object.assign(new Error("forbidden"), { status: 403 });
		return { email: "admin@example.org", isAdmin: true };
	}),
}));
vi.mock("#lib/server/logger.ts", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("#lib/server/config.ts", () => ({
	config: new Proxy(
		{
			set: async (k: string, v: string) => {
				setMock(k, v);
				state.store[k] = v;
			},
		} as Record<string, unknown>,
		{
			get: (target, key: string) =>
				key === "ENABLE_CONFIG_MANAGER"
					? state.manager
					: key in target
						? target[key]
						: state.store[key],
		}
	),
}));
import { GET, PUT } from "./+server";

const get = () => ({ locals: {} }) as unknown as Parameters<typeof GET>[0];
const put = (body: unknown) =>
	({
		locals: {},
		request: new Request("http://localhost/api/v2/admin/browser", {
			method: "PUT",
			body: JSON.stringify(body),
		}),
	}) as unknown as Parameters<typeof PUT>[0];

const valid = {
	enabled: true,
	sites_allow: ["shop.example.com", "*.example.org"],
	sites_deny: ["https://bank.test/login"],
};

beforeEach(() => {
	state.admin = true;
	state.manager = "true";
	state.store = {};
	setMock.mockClear();
});

describe("/api/v2/admin/browser", () => {
	it("is off by default, with the documented defaults", async () => {
		const body = await (await GET(get())).json();
		expect(body).toMatchObject({
			enabled: false,
			max_file_mb: 100,
			limits: { maxFileMb: { min: 1, max: 1024 } },
			sites_allow: [],
			sites_deny: [],
			configurable: true,
		});
	});

	it("saves every setting and returns what is stored", async () => {
		const body = await (await PUT(put(valid))).json();
		expect(body).toMatchObject({
			enabled: true,
			sites_allow: ["shop.example.com", "*.example.org"],
			sites_deny: ["bank.test"],
		});
		expect(setMock).toHaveBeenCalledWith("CHAT_BROWSER_ENABLED", "true");
		expect(setMock).not.toHaveBeenCalledWith("CHAT_BROWSER_MODEL", expect.anything());
		expect(setMock).toHaveBeenCalledWith("CHAT_BROWSER_SITES_DENY", "bank.test");
	});

	it("leaves alone what was not sent", async () => {
		await PUT(put(valid));
		setMock.mockClear();
		const body = await (await PUT(put({ sites_deny: [] }))).json();
		expect(body).toMatchObject({ enabled: true, sites_allow: valid.sites_allow, sites_deny: [] });
		expect(setMock.mock.calls.map(([key]) => key)).toEqual(["CHAT_BROWSER_SITES_DENY"]);
	});

	it("stores the file limit in MB, leaves it alone when an older page does not send it, and bounds it", async () => {
		const saved = await (await PUT(put({ ...valid, max_file_mb: 250 }))).json();
		expect(saved.max_file_mb).toBe(250);
		expect(setMock).toHaveBeenCalledWith("CHAT_BROWSER_MAX_FILE_MB", "250");
		setMock.mockClear();
		// An older admin page sends no max_file_mb: what is stored stays.
		const again = await (await PUT(put(valid))).json();
		expect(again.max_file_mb).toBe(250);
		expect(setMock).not.toHaveBeenCalledWith("CHAT_BROWSER_MAX_FILE_MB", expect.anything());
		await expect(PUT(put({ ...valid, max_file_mb: 0 }))).rejects.toMatchObject({ status: 400 });
		await expect(PUT(put({ ...valid, max_file_mb: 1025 }))).rejects.toMatchObject({
			status: 400,
		});
		await expect(PUT(put({ ...valid, max_file_mb: 1.5 }))).rejects.toMatchObject({ status: 400 });
	});

	it("refuses a site entry that is not an address, by name", async () => {
		await expect(
			PUT(put({ ...valid, sites_allow: ["shop.example.com", "not a site"] }))
		).rejects.toMatchObject({
			status: 400,
			body: { message: expect.stringContaining("not a site") },
		});
		expect(setMock).not.toHaveBeenCalled();
	});

	it("refuses a public suffix, which would cover thousands of unrelated sites", async () => {
		for (const entry of ["com", "co.uk", "*.com", "github.io", "https://com/"]) {
			await expect(PUT(put({ ...valid, sites_deny: [entry] }))).rejects.toMatchObject({
				status: 400,
				body: { message: expect.stringContaining("covers every site") },
			});
			await expect(PUT(put({ ...valid, sites_allow: [entry] }))).rejects.toMatchObject({
				status: 400,
			});
		}
		// Every comma- or line-separated entry is checked, not just the first.
		for (const entry of [
			"shop.example.com, com",
			"shop.example.com\nco.uk",
			"a.test,b.test,github.io",
		]) {
			await expect(PUT(put({ ...valid, sites_deny: [entry] }))).rejects.toMatchObject({
				status: 400,
			});
		}
		await expect(
			PUT(put({ ...valid, sites_allow: ["shop.example.com, not a site"] }))
		).rejects.toMatchObject({ status: 400 });
		expect(setMock).not.toHaveBeenCalled();
		// A site under a suffix is fine.
		await PUT(put({ ...valid, sites_allow: ["shop.example.co.uk", "alice.github.io"] }));
		expect(setMock).toHaveBeenCalled();
	});

	it("is for administrators only", async () => {
		state.admin = false;
		await expect(GET(get())).rejects.toMatchObject({ status: 403 });
		await expect(PUT(put(valid))).rejects.toMatchObject({ status: 403 });
	});

	it("says so when the deployment keeps configuration in the environment only", async () => {
		state.manager = "false";
		await expect(PUT(put(valid))).rejects.toMatchObject({ status: 409 });
		expect((await (await GET(get())).json()).configurable).toBe(false);
	});
});
