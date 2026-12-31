/**
 * A user or a base may choose only a reader of their own provider (`my/<name>`): any other stored
 * choice counts as the default wherever it is read. Real Mongo and blob store; the gateway's list,
 * the extraction, the embedder and Postgres are stubbed.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const { extractMock } = vi.hoisted(() => ({ extractMock: vi.fn() }));
vi.mock("./readers", () => ({
	readerModelsFor: async () => [
		{ id: "markitdown", local: true },
		{ id: "docling", local: true },
		{ id: "my/ocr", local: false },
	],
}));
vi.mock("#lib/server/files/extractDocument.ts", () => ({
	NO_READER_MESSAGE: "no reader",
	resolveExtractorModel: async () => "markitdown",
	extractorAvailable: async () => true,
	documentMime: (mime: string) => mime,
	isExtractableDocument: (mime: string) => mime === "application/pdf",
	extractDocument: extractMock,
}));
vi.mock("./embed", () => ({
	embed: async (_t: string, _m: string, texts: string[]) =>
		texts.map(() => Array.from({ length: 768 }, () => 0.1)),
}));
vi.mock("./db", async (original) => ({
	...(await original<typeof import("./db")>()),
	ensureSchema: async () => {},
	withClient: async (work: (client: unknown) => unknown) =>
		work({ query: async () => ({ rows: [] }) }),
}));

import { collections, ready } from "#lib/server/database.ts";
import { cleanupTestData, createTestUser } from "#lib/server/api/__tests__/testHelpers.ts";
import { removeBlobs } from "#lib/server/blobs/testing.ts";
import { userDocumentReader } from "#lib/server/files/userReader.ts";
import { docExtractGate, resetDocExtractGate } from "#lib/server/files/extractGate.ts";
import * as svc from "./service";

beforeAll(async () => {
	await ready;
}, 30_000);

afterEach(async () => {
	await cleanupTestData();
	await removeBlobs({});
	for (const name of [
		"settings",
		"vectorStores",
		"knowledgeDocuments",
		"knowledgeConfig",
	] as const) {
		await collections[name].deleteMany({});
	}
	resetDocExtractGate();
	extractMock.mockReset();
});

const caller = (userId: ObjectId) => ({ userId, email: "a@b.c", groups: [], isAdmin: false });

async function userWith(reader: string | undefined, local?: boolean) {
	const user = await createTestUser();
	await collections.settings.insertOne({
		userId: user.user._id,
		...(reader ? { documentReader: reader, documentReaderLocal: local } : {}),
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
	return user;
}

describe("a user's stored reader", () => {
	it("is the default when it is not one of their own, for uploads and new versions", async () => {
		const { locals } = await userWith("docling", true);
		expect(await userDocumentReader(locals)).toBeUndefined();
		expect(await docExtractGate(locals, "tok-1")).toEqual({
			token: "tok-1",
			readerModel: undefined,
			readerLocal: undefined,
		});
	});

	it("is kept when it is their own", async () => {
		const { locals } = await userWith("my/ocr", false);
		expect(await userDocumentReader(locals)).toEqual({ model: "my/ocr", local: false });
		expect(await docExtractGate(locals, "tok-2")).toMatchObject({ readerModel: "my/ocr" });
	});
});

async function makeBase(readerModel?: string) {
	const owner = new ObjectId();
	await collections.knowledgeConfig.insertOne({
		enabled: true,
		embeddingModel: "embed-test",
		chunkChars: 1200,
		chunkOverlap: 150,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	const made = await svc.createStore(caller(owner), { name: "kb" });
	if (readerModel) {
		await collections.vectorStores.updateOne(
			{ _id: new ObjectId(made.id) },
			{ $set: { readerModel, readerLocal: true } }
		);
	}
	return { owner, id: made.id };
}

async function attachPdf(owner: ObjectId, store: string) {
	extractMock.mockResolvedValue({ ok: true, text: "A sentence about the plan. ".repeat(20) });
	const up = await svc.storeUpload(
		{
			name: "a.pdf",
			bytes: Buffer.from(`%PDF-1.4 ${"x".repeat(2000)}`),
			mime: "application/pdf",
		},
		owner
	);
	return svc.attachFile(store, caller(owner), "tok", { file_id: up.id });
}

describe("a base's stored reader", () => {
	it("reads uploads and re-reads with the default when it is not the owner's own", async () => {
		const { owner, id } = await makeBase("docling");
		const document = await attachPdf(owner, id);
		expect(extractMock.mock.calls[0][0]).toMatchObject({ readerModel: null });
		expect(extractMock.mock.calls[0][0].readerLocal).toBeUndefined();

		extractMock.mockClear();
		await svc.rereadDocument(id, document.id, caller(owner), "tok", undefined);
		await vi.waitFor(() => expect(extractMock).toHaveBeenCalled());
		expect(extractMock.mock.calls[0][0]).toMatchObject({ readerModel: null });
	});

	it("answers no reader for it, and keeps an own one", async () => {
		const admins = await makeBase("docling");
		const base = await svc.reachableStore(admins.id, caller(admins.owner));
		expect((await svc.storeObject(base, caller(admins.owner), null)).reader_model).toBeNull();

		await collections.knowledgeConfig.deleteMany({});
		const own = await makeBase("my/ocr");
		const kept = await svc.reachableStore(own.id, caller(own.owner));
		expect((await svc.storeObject(kept, caller(own.owner), null)).reader_model).toBe("my/ocr");
		await attachPdf(own.owner, own.id);
		expect(extractMock.mock.calls[0][0]).toMatchObject({ readerModel: "my/ocr" });
	});

	it("takes an older client's choice of another reader as the default, and refuses an unknown one", async () => {
		const { owner, id } = await makeBase();
		const created = await svc.createStore(caller(owner), { name: "b", reader_model: "docling" });
		expect(created.reader_model).toBeNull();
		await svc.updateStoreReader(id, caller(owner), "tok", "my/ocr");
		const changed = await svc.updateStoreReader(id, caller(owner), "tok", "docling");
		expect(changed.reader_model).toBeNull();
		expect((await svc.reachableStore(id, caller(owner))).readerModel).toBeUndefined();
		await expect(svc.updateStoreReader(id, caller(owner), "tok", "nope")).rejects.toMatchObject({
			status: 400,
		});

		const document = await attachPdf(owner, id);
		extractMock.mockClear();
		await svc.rereadDocument(id, document.id, caller(owner), "tok", "docling");
		await vi.waitFor(() => expect(extractMock).toHaveBeenCalled());
		expect(extractMock.mock.calls[0][0]).toMatchObject({ readerModel: null });
	});
});
