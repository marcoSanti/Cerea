import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ status: vi.fn() }));
vi.mock("#lib/server/tools/status.ts", () => ({ toolsStatus: mocks.status }));

const { load: layoutLoad } = await import("./+layout.server");
const { load: schedulesLoad } = await import("./schedules/+page.server");

async function redirected(run: () => unknown): Promise<{ status: number; location: string }> {
	try {
		await run();
	} catch (e) {
		const r = e as { status?: number; location?: string };
		if (typeof r.status === "number" && typeof r.location === "string") return r as never;
		throw e;
	}
	throw new Error("did not redirect");
}

beforeEach(() => vi.clearAllMocks());

describe("/tools layout", () => {
	it("sends a visitor without an account to sign in, back to where they were", async () => {
		const res = await redirected(() =>
			layoutLoad({ locals: {}, url: new URL("http://x/tools/transcription") } as never)
		);
		expect(res).toEqual({ status: 302, location: "/login?next=%2Ftools%2Ftranscription" });
		expect(mocks.status).not.toHaveBeenCalled();
	});

	it("reads what the tools can do for a signed-in user, with their own token", async () => {
		mocks.status.mockResolvedValue({ transcription: { available: true } });
		const data = await layoutLoad({
			locals: { user: { _id: "u" }, token: "tok" },
			url: new URL("http://x/tools/schedules"),
		} as never);
		expect(mocks.status).toHaveBeenCalledWith("tok");
		expect(data).toEqual({ tools: { transcription: { available: true } } });
	});
});

describe("/tools/schedules", () => {
	it("opens when scheduled actions are on and moves to the next section when they are off", async () => {
		await expect(
			schedulesLoad({ parent: async () => ({ chatSchedulesEnabled: true }) } as never)
		).resolves.toEqual({});
		expect(await redirected(() => schedulesLoad({ parent: async () => ({}) } as never))).toEqual({
			status: 302,
			location: "/tools/extraction",
		});
	});
});
