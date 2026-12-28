/**
 * The chat's Undo of a replaced file (`cerea-files`' `undo_change`): who may press it, what each
 * answer of the computer becomes, and that no model can see or call the tool. The computer is a
 * fake MCP client; everything of Cerea's between the route and it is real.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { collections, ready } from "#lib/server/database.ts";
import { config } from "#lib/server/config.ts";

const computerMock = vi.hoisted(() => ({
	callTool: vi.fn(),
	listTools: vi.fn(),
	getClient: vi.fn(),
}));
vi.mock("#lib/server/mcp/clientPool.ts", () => ({
	getClient: computerMock.getClient,
	getAttributableClient: vi.fn(),
	evictFromPool: vi.fn(),
	forgetLocalConnection: vi.fn(),
	forgetLocalEra: vi.fn(),
	leaseConnection: vi.fn(),
	releaseClient: vi.fn(),
	retainClient: vi.fn(),
}));
vi.mock("#lib/server/localConnectors.ts", () => ({
	requireLocalConnectors: (locals: App.Locals) => ({ userId: locals.user?._id }),
}));
vi.mock("#lib/server/logger.ts", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { POST } = await import("../../../routes/conversation/[id]/undo-change/+server.ts");
const { callMcpTool } = await import("./httpClient");
const { prepareSharedFolderCall } = await import("./sharedFolderFiles");
const { getOpenAiToolsForMcp, listMcpServerTools, resetMcpToolsCache } = await import("./tools");

beforeAll(async () => {
	await ready;
	config.PUBLIC_ORIGIN ||= "https://cerea.test";
});

const userId = new ObjectId();
const made: ObjectId[] = [];
afterEach(async () => {
	await collections.conversations.deleteMany({ _id: { $in: made.splice(0) } });
});
beforeEach(() => {
	resetMcpToolsCache();
	computerMock.callTool.mockReset();
	computerMock.listTools.mockReset();
	computerMock.getClient.mockReset().mockImplementation(async () => ({
		callTool: computerMock.callTool,
		listTools: computerMock.listTools,
		getProtocolEra: () => "modern",
	}));
});

const deviceId = new ObjectId().toString();
const ID = "0123456789abcdef0123456789abcdef";
const filesServer = { name: "files", url: `machine://${deviceId}/cerea-files?user=${userId}` };

async function chat(owner = userId): Promise<ObjectId> {
	const _id = new ObjectId();
	made.push(_id);
	await collections.conversations.insertOne({
		_id,
		userId: owner,
		title: "t",
		model: "m",
		messages: [],
		folderUndos: [{ id: ID, deviceId, undone: false }],
		folderFiles: [{ deviceId, path: "/s/a.txt", revision: "rev-2" }],
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	return _id;
}

async function press(conversationId: ObjectId, body: unknown = { id: ID }, user = userId) {
	const url = new URL(`https://cerea.test/conversation/${conversationId}/undo-change`);
	const request = new Request(url, {
		method: "POST",
		headers: { "content-type": "application/json", origin: url.origin },
		body: JSON.stringify(body),
	});
	try {
		const res = await POST({
			params: { id: conversationId.toString() },
			locals: { user: { _id: user }, sessionId: "s" },
			request,
			url,
		} as never);
		return { status: res.status, body: await res.json() };
	} catch (err) {
		return { status: (err as { status: number }).status, body: null };
	}
}

const restored = () =>
	computerMock.callTool.mockResolvedValue({ content: [{ type: "text", text: "Restored" }] });
const refused = (code: string) =>
	computerMock.callTool.mockResolvedValue({
		content: [{ type: "text", text: "no" }],
		isError: true,
		_meta: { "cerea/undo_error": code },
	});
const rowOf = (_id: ObjectId) => collections.conversations.findOne({ _id });

describe("POST undo-change", () => {
	it("asks the computer on record, marks it undone and keeps the chat's revision", async () => {
		const id = await chat();
		restored();
		expect(await press(id, { id: ID, deviceId: new ObjectId().toString() })).toEqual({
			status: 200,
			body: { ok: true },
		});
		expect(computerMock.getClient.mock.calls[0][0].url).toBe(filesServer.url);
		expect(computerMock.callTool.mock.calls[0][0]).toEqual({
			name: "undo_change",
			arguments: { id: ID },
		});
		const row = await rowOf(id);
		expect(row?.folderUndos).toEqual([{ id: ID, deviceId, undone: true }]);
		// The next save is checked against the chat's own version, so it is refused until a new read.
		expect(row?.folderFiles?.[0].revision).toBe("rev-2");

		// A second press has nothing to ask.
		expect((await press(id)).body).toEqual({ ok: true });
		expect(computerMock.callTool).toHaveBeenCalledTimes(1);
	});

	it("keeps the revision the change left for a file the chat never read, and no other", async () => {
		const id = await chat();
		await collections.conversations.updateOne({ _id: id }, { $set: { folderFiles: [] } });
		computerMock.callTool.mockResolvedValue({
			content: [{ type: "text", text: "Restored" }],
			_meta: { "cerea/replaced": { path: "/s/A.txt", revision: "rev-after" } },
		});
		await press(id);
		expect((await rowOf(id))?.folderFiles).toEqual([
			{ deviceId, path: "/s/a.txt", revision: "rev-after" },
		]);
		// The next save of that file is sent with it, so the computer refuses it until a read.
		const sent = await prepareSharedFolderCall(
			filesServer,
			"write_file",
			{ path: "/s/A.txt", content: "x" },
			undefined,
			id
		);
		expect(sent).toMatchObject({ ok: true, args: { revision: "rev-after" } });

		const read = await chat();
		await press(read);
		expect((await rowOf(read))?.folderFiles).toEqual([
			{ deviceId, path: "/s/a.txt", revision: "rev-2" },
		]);
	});

	it("answers two presses at once from one call", async () => {
		const id = await chat();
		restored();
		const both = await Promise.all([press(id), press(id)]);
		expect(both.map((r) => r.body)).toEqual([{ ok: true }, { ok: true }]);
		expect(computerMock.callTool).toHaveBeenCalledTimes(1);
	});

	it("is the owner's alone, and only for this chat's changes", async () => {
		const id = await chat();
		restored();
		expect((await press(id, { id: ID }, new ObjectId())).status).toBe(404);
		expect((await press(new ObjectId())).status).toBe(404);
		const other = await chat();
		await collections.conversations.updateOne({ _id: other }, { $unset: { folderUndos: "" } });
		expect(await press(other)).toEqual({ status: 410, body: { ok: false, reason: "gone" } });
		expect((await press(id, { id: "nope" })).status).toBe(400);
		expect(computerMock.callTool).not.toHaveBeenCalled();
		expect((await rowOf(id))?.folderUndos?.[0].undone).toBe(false);
	});

	it.each([
		["changed", 409],
		["gone", 410],
		["folder", 403],
		["missing", 404],
		["failed", 502],
	])("says %s and marks nothing", async (reason, status) => {
		const id = await chat();
		refused(reason);
		expect(await press(id)).toEqual({ status, body: { ok: false, reason } });
		expect((await rowOf(id))?.folderUndos?.[0].undone).toBe(false);
	});

	it("says the computer is offline when it cannot be reached", async () => {
		const id = await chat();
		computerMock.getClient.mockRejectedValue(new Error("no link"));
		expect(await press(id)).toEqual({ status: 503, body: { ok: false, reason: "offline" } });
	});
});

describe("undo_change and models", () => {
	const listing = {
		tools: [
			{ name: "write_file", inputSchema: { type: "object" } },
			{ name: "undo_change", inputSchema: { type: "object" } },
		],
	};

	it("is never offered from cerea-files, whatever the computer lists", async () => {
		computerMock.listTools.mockResolvedValue(listing);
		const { tools, mapping } = await getOpenAiToolsForMcp([filesServer]);
		expect(tools.map((t) => t.function.name)).toEqual(["write_file"]);
		expect(Object.keys(mapping)).toEqual(["write_file"]);
		resetMcpToolsCache();
		expect((await listMcpServerTools(filesServer)).map((t) => t.name)).toEqual(["write_file"]);
		// Judged by the address: another server's tool of that name is its own affair.
		const remote = await getOpenAiToolsForMcp([
			{ name: "cerea-files", url: "https://example.test/mcp" },
		]);
		expect(Object.keys(remote.mapping)).toContain("undo_change");
	});

	it("cannot be called but by Cerea's own Undo", async () => {
		await expect(callMcpTool(filesServer, "undo_change", { id: ID })).rejects.toThrow(
			"Unknown tool"
		);
		expect(computerMock.callTool).not.toHaveBeenCalled();
		restored();
		await callMcpTool(filesServer, "undo_change", { id: ID }, { forCerea: true });
		expect(computerMock.callTool).toHaveBeenCalledTimes(1);
	});
});
