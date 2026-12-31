import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("#lib/server/knowledge/readers.ts", () => ({
	readerModelsFor: async () => [
		{ id: "markitdown", local: true },
		{ id: "mistral-ocr", local: false },
		{ id: "my/ocr", local: false },
		{ id: "my/other", local: false },
	],
}));
vi.mock("#lib/server/files/extractDocument.ts", () => ({
	resolveExtractorModel: async () => "markitdown",
}));

import { collections, ready } from "#lib/server/database.ts";
import { cleanupTestData, createTestUser } from "#lib/server/api/__tests__/testHelpers.ts";
import { testRequest } from "#lib/server/__tests__/testRequest.ts";
import { userDocumentReader } from "#lib/server/files/userReader.ts";
import { GET, PUT } from "./+server";

beforeAll(async () => {
	await ready;
}, 30000);

afterEach(async () => {
	await cleanupTestData();
	await collections.settings.deleteMany({});
});

const put = (locals: App.Locals, body: unknown) =>
	testRequest(PUT, {
		path: "/api/v2/user/document-reader",
		method: "PUT",
		locals,
		body: JSON.stringify(body),
		headers: { "content-type": "application/json" },
	});

describe("/api/v2/user/document-reader", () => {
	it("starts as the deployment's default, listing only the user's own readers", async () => {
		const user = await createTestUser();
		const locals = { ...user.locals, token: "tok" };
		const res = await testRequest(GET, { path: "/api/v2/user/document-reader", locals });
		expect(await res.json()).toEqual({
			reader_model: null,
			reader_models: ["my/ocr", "my/other"],
			reader_default: "markitdown",
		});
		expect(await userDocumentReader(locals)).toBeUndefined();
	});

	it("saves an own reader, and chat uploads resolve it", async () => {
		const user = await createTestUser();
		const locals = { ...user.locals, token: "tok" };
		expect((await put(locals, { reader_model: "my/ocr" })).status).toBe(200);
		expect(await userDocumentReader(locals)).toEqual({ model: "my/ocr", local: false });
		const res = await testRequest(GET, { path: "/api/v2/user/document-reader", locals });
		expect(((await res.json()) as { reader_model: string }).reader_model).toBe("my/ocr");
	});

	it("refuses a model the user may not use with a 400, and keeps what was saved", async () => {
		const user = await createTestUser();
		const locals = { ...user.locals, token: "tok" };
		await put(locals, { reader_model: "my/other" });
		const res = await put(locals, { reader_model: "someone-elses-ocr" });
		expect(res.status).toBe(400);
		expect(await userDocumentReader(locals)).toEqual({ model: "my/other", local: false });
	});

	it("null goes back to the deployment's default", async () => {
		const user = await createTestUser();
		const locals = { ...user.locals, token: "tok" };
		await put(locals, { reader_model: "my/other" });
		expect((await put(locals, { reader_model: null })).status).toBe(200);
		expect(await userDocumentReader(locals)).toBeUndefined();
	});

	it("takes another reader they may use as the default (older clients), not as an error", async () => {
		const user = await createTestUser();
		const locals = { ...user.locals, token: "tok" };
		await put(locals, { reader_model: "my/ocr" });
		const res = await put(locals, { reader_model: "markitdown" });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ reader_model: null });
		expect((await collections.settings.findOne({}))?.documentReader).toBeUndefined();
	});

	it("a body that is not an object, or a non-string reader, is a 400, not a 500", async () => {
		const user = await createTestUser();
		const locals = { ...user.locals, token: "tok" };
		for (const body of [null, "docling", 7, [], { reader_model: 5 }, { reader_model: ["x"] }, {}]) {
			expect((await put(locals, body)).status).toBe(400);
		}
	});
});
