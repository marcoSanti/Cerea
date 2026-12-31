/**
 * The default reader is served with knowledge off (chat uploads are read with it too), to
 * administrators only, and a model of the administrator's own provider is never a default.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { adminState, getMock } = vi.hoisted(() => ({
	adminState: { admin: true },
	getMock: vi.fn(),
}));

vi.mock("#lib/server/admin.ts", () => ({
	requireAdmin: vi.fn(async () => {
		if (!adminState.admin) throw Object.assign(new Error("forbidden"), { status: 403 });
		return { email: "admin@example.org", isAdmin: true };
	}),
}));
vi.mock("#lib/server/knowledgeEnabled.ts", () => ({ knowledgeEnabled: () => false }));
vi.mock("#lib/server/gatewayServer.ts", async (original) => ({
	...(await original<typeof import("#lib/server/gatewayServer.ts")>()),
	gateway: { get: getMock },
}));

import { collections, ready } from "#lib/server/database.ts";
import { adminStatus, readConfig } from "#lib/server/knowledge/service.ts";
import { GET as knowledgeGet } from "../knowledge/+server";
import { GET, PUT } from "./+server";

const event = (body?: unknown) =>
	({
		locals: { token: "t" },
		request: new Request("http://localhost/api/v2/admin/document-reader", {
			method: body === undefined ? "GET" : "PUT",
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		}),
	}) as never;

beforeAll(async () => {
	await ready;
});

beforeEach(() => {
	adminState.admin = true;
	getMock.mockResolvedValue({
		data: [
			{ id: "my/scan", kind: "ocr" },
			{ id: "my/embed", kind: "embedding" },
			{ id: "embed-1", kind: "embedding" },
			{ id: "vendor/scan-reader", kind: "ocr" },
		],
	});
});

afterEach(async () => {
	await collections.knowledgeConfig.deleteMany({});
	await collections.knowledgeConfigHistory.deleteMany({});
});

describe("/api/v2/admin/document-reader", () => {
	it("reads and saves the reader with knowledge off, the rest staying refused", async () => {
		const saved = await PUT(event({ extractor_model: "vendor/scan-reader" }));
		expect(saved.status).toBe(200);
		expect((await readConfig()).extractorModel).toBe("vendor/scan-reader");

		await expect((await GET(event())).json()).resolves.toEqual({
			extractor_model: "vendor/scan-reader",
			extractor_source: "stored",
			available_extractor_models: [{ id: "vendor/scan-reader", local: false }],
		});
		await expect(knowledgeGet(event())).rejects.toMatchObject({ status: 404 });
	});

	it("refuses a model of the administrator's own provider", async () => {
		await expect(PUT(event({ extractor_model: "my/scan" }))).rejects.toMatchObject({
			status: 400,
		});
		expect((await readConfig()).extractorModel ?? null).toBeNull();
	});

	it("is for administrators only", async () => {
		adminState.admin = false;
		await expect(GET(event())).rejects.toMatchObject({ status: 403 });
		await expect(PUT(event({ extractor_model: null }))).rejects.toMatchObject({ status: 403 });
	});
});

describe("the Knowledge screen's lists", () => {
	it("leave out the administrator's own models, and ignore one already stored", async () => {
		await collections.knowledgeConfig.insertOne({ extractorModel: "my/scan" } as never);

		const status = await adminStatus("t");

		expect(status.available_embedding_models).toEqual(["embed-1"]);
		expect(status.available_extractor_models).toEqual([{ id: "vendor/scan-reader", local: false }]);
		expect(status).toMatchObject({
			extractor_model: "vendor/scan-reader",
			extractor_source: "first-available",
		});
	});
});
