import { beforeEach, describe, expect, it, vi } from "vitest";

const saved: { doc: Record<string, unknown> | null } = { doc: null };
vi.mock("#lib/server/admin.ts", () => ({ requireAdmin: vi.fn(async () => ({ email: "a@b" })) }));
vi.mock("#lib/server/logger.ts", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("#lib/server/agentReviewModels.ts", () => ({
	probeDecisionModels: vi.fn(async () => ({
		models: ["judge"],
		reachable: true,
		configured: true,
	})),
}));
vi.mock("#lib/server/database.ts", () => ({
	collections: {
		chatToolAutoConfig: {
			findOne: vi.fn(async () => saved.doc),
			updateOne: vi.fn(async (_f: unknown, u: { $set: Record<string, unknown> }) => {
				saved.doc = { ...saved.doc, ...u.$set };
			}),
		},
	},
}));
vi.mock("#lib/server/config.ts", () => ({ config: { CHAT_AUTO_PERMISSIONS: "true" } }));

import { GET, PUT } from "./+server";

const call = (handler: typeof GET | typeof PUT, payload?: unknown) =>
	(handler as (e: unknown) => Promise<Response>)({
		locals: { token: "t" },
		request: new Request("http://x", { method: "PUT", body: JSON.stringify(payload) }),
	});

describe("admin chat tool approval", () => {
	beforeEach(() => {
		saved.doc = null;
	});

	it("starts on Allow, with the default policy text shown", async () => {
		const res = await call(GET);
		const data = await res.json();
		expect(data.settings.mode).toBe("allow");
		expect(data.settings.instructions).toBe(data.frame.defaultInstructions);
		expect(data.decisionModels).toEqual(["judge"]);
	});

	it("refuses Auto without a decision model", async () => {
		await expect(
			call(PUT, { mode: "auto", decisionModelId: null, threshold: 0.85, instructions: "" })
		).rejects.toMatchObject({ status: 400 });
	});

	it("leaves alone what was not sent", async () => {
		await call(PUT, {
			mode: "auto",
			decisionModelId: "judge",
			threshold: 0.9,
			instructions: "Mine",
		});
		const { settings } = await (await call(PUT, { threshold: 0.7 })).json();
		expect(settings).toMatchObject({
			mode: "auto",
			decisionModelId: "judge",
			threshold: 0.7,
			instructions: "Mine",
		});
		// Auto still needs its model.
		await expect(call(PUT, { decisionModelId: null })).rejects.toMatchObject({ status: 400 });
	});

	it("refuses a threshold under the floor and fence markers", async () => {
		await expect(
			call(PUT, { mode: "auto", decisionModelId: "judge", threshold: 0.2, instructions: "" })
		).rejects.toMatchObject({ status: 400 });
		await expect(
			call(PUT, { mode: "auto", decisionModelId: "judge", threshold: 0.9, instructions: "x ``` y" })
		).rejects.toMatchObject({ status: 400 });
	});

	it("stores Auto with a model, and stores the default text as empty", async () => {
		const res = await call(PUT, {
			mode: "auto",
			decisionModelId: "judge",
			threshold: 0.9,
			instructions: "",
		});
		const data = await res.json();
		expect(data.settings).toMatchObject({ mode: "auto", decisionModelId: "judge", threshold: 0.9 });
		expect(saved.doc?.instructions).toBe("");
	});
});
