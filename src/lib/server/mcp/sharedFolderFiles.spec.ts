/**
 * Saving files of the chat into a shared folder (`cerea-files`), through the two ways a connector
 * call runs: in the turn (`executeToolCalls`) and after an approval card (`resumeParkedToolCall`).
 * The connector is mocked: what is under test is what Cerea sends it and what it keeps.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { collections, ready } from "#lib/server/database.ts";
import {
	deleteConversationDeliverables,
	storeDeliverable,
} from "#lib/server/execution/deliverables.ts";
import { MessageToolUpdateType, MessageUpdateType } from "#lib/types/MessageUpdate.ts";
import { ToolResultStatus } from "#lib/types/Tool.ts";
import type {
	BuiltinTool,
	BuiltinToolContext,
} from "#lib/server/textGeneration/builtinTools/types.ts";
import { parseToolArguments } from "#lib/server/textGeneration/mcp/toolArgs.ts";
import { toPrimitive } from "#lib/server/textGeneration/mcp/toolParams.ts";
import { tinyXlsx } from "./resultFilesFixtures";

const mcpMock = vi.hoisted(() => ({ callMcpTool: vi.fn() }));

vi.mock("#lib/server/mcp/httpClient.ts", () => ({
	callMcpTool: mcpMock.callMcpTool,
	getMcpToolTimeoutMs: () => 1_000,
}));
vi.mock("#lib/server/mcp/clientPool.ts", () => ({ getClient: vi.fn(async () => ({})) }));
vi.mock("#lib/server/logger.ts", () => ({
	logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { executeToolCalls } = await import("#lib/server/textGeneration/mcp/toolInvocation.ts");
const { resumeParkedToolCall } = await import("./resumeElicitation");
const { makeTruncator, runNestedAgent } =
	await import("#lib/server/textGeneration/builtinTools/nestedAgent.ts");
const { stopMessages, failureMessages } =
	await import("#lib/server/textGeneration/builtinTools/delegateTool.ts");
const {
	folderFileKey,
	OLDER_COMPUTER_REFUSAL,
	recordSharedFolderCall,
	MAX_FOLDER_FILES,
	MAX_FOLDER_UNDOS,
} = await import("./sharedFolderFiles");
const { buildEntries, withUndos } = await import("#lib/server/subAgentTranscripts/entries.ts");

beforeAll(async () => {
	await ready;
});

const userId = new ObjectId();
let conversations: ObjectId[] = [];
let devices: ObjectId[] = [];
afterEach(async () => {
	await deleteConversationDeliverables(conversations);
	await collections.conversations.deleteMany({ _id: { $in: conversations } });
	await collections.mcpElicitations.deleteMany({ conversationId: { $in: conversations } });
	await collections.codeDevices.deleteMany({ _id: { $in: devices } });
	conversations = [];
	devices = [];
});
beforeEach(() => mcpMock.callMcpTool.mockReset());

async function chat(): Promise<ObjectId> {
	const _id = new ObjectId();
	conversations.push(_id);
	await collections.conversations.insertOne({
		_id,
		title: "t",
		model: "m",
		messages: [],
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	return _id;
}

/** A computer and its `cerea-files`, with or without a galopin that saves any file. */
async function computer(saves: boolean) {
	const _id = new ObjectId();
	devices.push(_id);
	await collections.codeDevices.insertOne({
		_id,
		userId,
		machineId: _id.toString(),
		name: "laptop",
		status: "paired",
		machine: { mode: "connectors", capabilities: saves ? { sharedFileSave: true } : {} },
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
	return {
		id: _id.toString(),
		server: { name: "files", url: `machine://${_id}/cerea-files?user=${userId}` },
	};
}

const TOOLS = ["write_file", "edit_file", "read_document", "move_file"];
const mappingFor = (server: string) =>
	Object.fromEntries(TOOLS.map((tool) => [tool, { fnName: tool, server, tool }]));

async function run(
	conversationId: ObjectId,
	server: { name: string; url: string },
	name: string,
	args: Record<string, unknown>,
	ask = false
) {
	const updates = [];
	for await (const event of executeToolCalls({
		calls: [{ id: "call_1", name, arguments: JSON.stringify(args) }],
		mapping: mappingFor(server.name),
		servers: [server],
		parseArgs: parseToolArguments,
		toPrimitive,
		processToolOutput: (text: string) => ({ annotated: text, sources: [] }),
		elicitation: { conversationId, messageId: "msg-1" },
		...(ask
			? {
					toolApproval: {
						policy: "manual" as const,
						approvedTools: new Set<string>(),
						webFetchAllowedUrls: new Set<string>(),
					},
				}
			: {}),
	})) {
		if (event.type === "update") updates.push(event.update);
	}
	return updates;
}

const errorOf = (updates: Awaited<ReturnType<typeof run>>) =>
	updates.flatMap((u) =>
		u.type === MessageUpdateType.Tool && u.subtype === MessageToolUpdateType.Error
			? [u.message]
			: []
	)[0];

/** A file of the chat, stored the way the chat stores the ones it makes. */
async function storeFile(conversationId: ObjectId, bytes: Buffer, name: string) {
	const stored = await storeDeliverable({
		conversationId,
		name,
		mime: "application/octet-stream",
		bytes,
	});
	expect(stored).toMatchObject({ ok: true });
}

const sentArgs = () => mcpMock.callMcpTool.mock.calls.at(-1)?.[2] as Record<string, unknown>;
const answer = (meta?: Record<string, unknown>) =>
	mcpMock.callMcpTool.mockResolvedValueOnce({
		text: "ok",
		isError: false,
		...(meta ? { meta } : {}),
	});
const fileMeta = (path: string, revision: string) => ({ "cerea/file": { path, revision } });
const kept = async (conversationId: ObjectId) =>
	(await collections.conversations.findOne({ _id: conversationId }))?.folderFiles ?? [];

/** Accepts the card the last run opened and runs the call, as the server's resume does. */
async function approve(conversationId: ObjectId, server: { name: string; url: string }) {
	const row = await collections.mcpElicitations.findOne({ conversationId, status: "pending" });
	if (!row) throw new Error("no card was opened");
	await collections.mcpElicitations.updateOne(
		{ _id: row._id },
		{ $set: { status: "resolved", action: "accept", content: { scope: "once" } } }
	);
	const outcome = await resumeParkedToolCall({
		conversationId,
		elicitationId: row.elicitationId,
		extraServers: [server],
		viaServer: true,
	});
	return { row, outcome };
}

describe("saving a file of the chat", () => {
	it("is sent as base64 with the encoding, whatever the model wrote", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		const xlsx = tinyXlsx();
		await storeFile(conversationId, xlsx, "book.xlsx");

		for (const content of [
			{ $file: "book.xlsx" },
			{ $file: "book.xlsx", encoding: "utf8" },
			// The declared type is a string, so some models write the reference as JSON text.
			'{"$file": "book.xlsx"}',
		]) {
			answer();
			const updates = await run(conversationId, pc.server, "write_file", {
				path: "/shared/book.xlsx",
				content,
				encoding: "utf-8",
			});
			expect(errorOf(updates)).toBeUndefined();
			expect(sentArgs()).toEqual({
				path: "/shared/book.xlsx",
				content: xlsx.toString("base64"),
				encoding: "base64",
			});
			expect(JSON.stringify(updates)).not.toContain(xlsx.toString("base64").slice(0, 60));
		}
	});

	it("takes up to 30 MB for cerea-files, and refuses more", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		await storeFile(conversationId, Buffer.alloc(20 * 1024 * 1024, 1), "big.bin");
		answer();
		await run(conversationId, pc.server, "write_file", {
			path: "/s/big.bin",
			content: { $file: "big.bin" },
		});
		expect((sentArgs().content as string).length).toBeGreaterThan(26 * 1024 * 1024);

		await storeFile(conversationId, Buffer.alloc(30 * 1024 * 1024 + 1, 1), "huge.bin");
		mcpMock.callMcpTool.mockClear();
		const updates = await run(conversationId, pc.server, "write_file", {
			path: "/s/huge.bin",
			content: { $file: "huge.bin" },
		});
		expect(errorOf(updates)).toContain("over the 30.0 MB limit");
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
	});

	it("gives an older computer text of up to 1 MB and nothing else", async () => {
		const conversationId = await chat();
		const pc = await computer(false);
		await storeFile(conversationId, Buffer.from("héllo\n"), "note.txt");
		await storeFile(conversationId, tinyXlsx(), "book.xlsx");
		await storeFile(conversationId, Buffer.alloc(1024 * 1024 + 1, 97), "long.txt");

		answer();
		await run(conversationId, pc.server, "write_file", {
			path: "/s/note.txt",
			content: { $file: "note.txt", encoding: "base64" },
			encoding: "base64",
		});
		expect(sentArgs()).toEqual({ path: "/s/note.txt", content: "héllo\n" });
		mcpMock.callMcpTool.mockClear();

		for (const args of [
			{ path: "/s/book.xlsx", content: { $file: "book.xlsx" } },
			{ path: "/s/book.xlsx", content: { $file: "book.xlsx", encoding: "base64" } },
			{ path: "/s/long.txt", content: { $file: "long.txt" } },
			{ path: "/s/a.bin", content: "AAAA", encoding: "base64" },
		]) {
			expect(errorOf(await run(conversationId, pc.server, "write_file", args))).toBe(
				OLDER_COMPUTER_REFUSAL
			);
		}
		// A file that is not there says so, not that the computer is old.
		expect(
			errorOf(
				await run(conversationId, pc.server, "write_file", {
					path: "/s/x",
					content: { $file: "missing.txt" },
				})
			)
		).toContain("missing.txt");
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
	});

	it("sends the revision it kept, over the one the model passed, and keeps the newest", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		answer(fileMeta("/s/Report.docx", "rev-1"));
		await run(conversationId, pc.server, "read_document", { path: "/s/Report.docx" });
		expect(await kept(conversationId)).toEqual([
			{ deviceId: pc.id, path: "/s/report.docx", revision: "rev-1" },
		]);

		answer(fileMeta("/s/Report.docx", "rev-2"));
		await run(conversationId, pc.server, "write_file", {
			path: "/s//./x/../Report.docx",
			content: "new",
			overwrite: true,
			revision: "made-up",
		});
		expect(sentArgs().revision).toBe("rev-1");
		expect(await kept(conversationId)).toEqual([
			{ deviceId: pc.id, path: "/s/report.docx", revision: "rev-2" },
		]);

		// The computer's refusal of a file changed since is the call's error, and keeps nothing new.
		mcpMock.callMcpTool.mockResolvedValueOnce({
			text: "/s/Report.docx changed since it was read (or appeared): read it again before changing it",
			isError: true,
		});
		const updates = await run(conversationId, pc.server, "write_file", {
			path: "/s/Report.docx",
			content: "again",
			overwrite: true,
		});
		expect(errorOf(updates)).toContain("changed since it was read");
		expect(sentArgs().revision).toBe("rev-2");
		expect((await kept(conversationId))[0].revision).toBe("rev-2");

		// A path the chat never read is sent as written; so is another computer's same path.
		answer();
		await run(conversationId, pc.server, "write_file", { path: "/s/other.txt", content: "x" });
		expect(sentArgs()).toEqual({ path: "/s/other.txt", content: "x" });
		const second = await computer(true);
		answer();
		await run(conversationId, second.server, "write_file", {
			path: "/s/Report.docx",
			content: "x",
		});
		expect(sentArgs()).not.toHaveProperty("revision");
	});

	it("carries the kept revision over a move", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		for (const [path, revision] of [
			["/s/a.txt", "rev-a"],
			["/s/b.txt", "stale"],
		]) {
			await recordSharedFolderCall(pc.server, fileMeta(path, revision), conversationId);
		}
		answer({ "cerea/moved": { from: "/s/a.txt", to: "/s/b.txt" } });
		await run(conversationId, pc.server, "move_file", {
			source: "/s/a.txt",
			destination: "/s/b.txt",
		});
		expect(await kept(conversationId)).toEqual([
			{ deviceId: pc.id, path: "/s/b.txt", revision: "rev-a" },
		]);
	});

	it("moves an edit's revision on only from the one it kept", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		await recordSharedFolderCall(pc.server, fileMeta("/s/a.txt", "rev-1"), conversationId);
		const edit = async (path: string, previous: string, revision: string) => {
			answer({ "cerea/file": { path, revision, previous } });
			await run(conversationId, pc.server, "edit_file", { path, old: "a", new: "b" });
		};

		await edit("/s/a.txt", "rev-1", "rev-2");
		expect((await kept(conversationId))[0].revision).toBe("rev-2");

		// Changed on disk since: the edit's result is not a read of the file.
		await edit("/s/a.txt", "rev-outside", "rev-3");
		expect((await kept(conversationId))[0].revision).toBe("rev-2");
		answer();
		await run(conversationId, pc.server, "write_file", { path: "/s/a.txt", content: "x" });
		expect(sentArgs().revision).toBe("rev-2");

		// A file the chat never read gets no record from an edit.
		await edit("/s/other.txt", "rev-1", "rev-2");
		expect((await kept(conversationId)).map((f) => f.path)).toEqual(["/s/a.txt"]);
		const empty = await chat();
		await recordSharedFolderCall(
			pc.server,
			{ "cerea/file": { path: "/s/a.txt", revision: "rev-2", previous: "rev-1" } },
			empty
		);
		expect(await kept(empty)).toEqual([]);
	});

	it("carries the records of the files in a moved folder", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		const other = await computer(true);
		for (const [path, revision] of [
			["/a/b/c.txt", "rev-c"],
			["/a/b/d/é.txt", "rev-e"],
			["/a/bc/x.txt", "rev-x"],
			["/a/new/c.txt", "stale"],
			["/a/new/gone.txt", "stale"],
			["/a/newer.txt", "rev-n"],
		]) {
			await recordSharedFolderCall(pc.server, fileMeta(path, revision), conversationId);
		}
		await recordSharedFolderCall(other.server, fileMeta("/a/b/c.txt", "rev-o"), conversationId);
		answer({ "cerea/moved": { from: "/a/b", to: "/a/New" } });
		await run(conversationId, pc.server, "move_file", { source: "/a/b", destination: "/a/New" });
		expect((await kept(conversationId)).map((f) => [f.deviceId, f.path, f.revision])).toEqual([
			[pc.id, "/a/bc/x.txt", "rev-x"],
			[pc.id, "/a/newer.txt", "rev-n"],
			[other.id, "/a/b/c.txt", "rev-o"],
			[pc.id, "/a/new/c.txt", "rev-c"],
			[pc.id, "/a/new/d/é.txt", "rev-e"],
		]);
	});

	it("sends a text file's byte-order mark along", async () => {
		const conversationId = await chat();
		const pc = await computer(false);
		const bytes = Buffer.from("\ufeffa;b\r\n1;2\r\n");
		await storeFile(conversationId, bytes, "data.csv");
		answer();
		await run(conversationId, pc.server, "write_file", {
			path: "/s/data.csv",
			content: { $file: "data.csv" },
		});
		expect(Buffer.from(sentArgs().content as string).equals(bytes)).toBe(true);
	});

	it("keeps and sends revisions in a sub-agent, which gets no file of the chat", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		await storeFile(conversationId, tinyXlsx(), "book.xlsx");
		const calls = [
			["read_document", { path: "/s/a.txt" }],
			["write_file", { path: "/s/a.txt", content: "x" }],
			["write_file", { path: "/s/book.xlsx", content: { $file: "book.xlsx" } }],
		] as const;
		let round = 0;
		const create = vi.fn(async () => {
			const next = calls[round++];
			const message = next
				? {
						tool_calls: [
							{
								id: `call_${round}`,
								type: "function",
								function: { name: next[0], arguments: JSON.stringify(next[1]) },
							},
						],
					}
				: { content: "done" };
			return { choices: [{ message, finish_reason: "stop" }] };
		});
		answer(fileMeta("/s/a.txt", "rev-1"));
		answer(fileMeta("/s/a.txt", "rev-2"));
		await runNestedAgent(
			{
				label: "delegate",
				displayName: "Sub-agent",
				systemPrompt: "s",
				task: "do it",
				allowedTools: new Set(TOOLS),
				maxIterations: 5,
				truncateOutput: makeTruncator(1_000, 500, 200),
				stop: stopMessages("the task"),
				failure: failureMessages("Sub-agent"),
				progress: { start: "start", done: "done" },
			},
			{ uuid: "u", toolCallId: "c", conversationId },
			{
				openai: { chat: { completions: { create } } } as never,
				completionBase: { model: "m", stream: true },
				requestHeaders: {},
				servers: [pc.server],
				mapping: mappingFor(pc.server.name),
				mcpTools: TOOLS.map((name) => ({
					type: "function" as const,
					function: { name, description: name, parameters: { type: "object" } },
				})),
				hostBuiltinTools: [],
				toolApproval: { policy: "always-allow", approvedTools: new Set() },
			}
		);

		expect(mcpMock.callMcpTool.mock.calls.map((c) => c[2])).toEqual([
			{ path: "/s/a.txt" },
			{ path: "/s/a.txt", content: "x", revision: "rev-1" },
		]);
		expect((await kept(conversationId))[0].revision).toBe("rev-2");
		expect(JSON.stringify(create.mock.calls.at(-1))).toContain(
			"File references can only be used inside a conversation"
		);
	});

	it("keeps at most the cap, dropping the oldest", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		await collections.conversations.updateOne(
			{ _id: conversationId },
			{
				$set: {
					folderFiles: Array.from({ length: MAX_FOLDER_FILES }, (_, i) => ({
						deviceId: pc.id,
						path: `/s/${i}`,
						revision: "r",
					})),
				},
			}
		);
		await recordSharedFolderCall(pc.server, fileMeta("/s/new", "r"), conversationId);
		const list = await kept(conversationId);
		expect(list).toHaveLength(MAX_FOLDER_FILES);
		expect([list[0].path, list.at(-1)?.path]).toEqual(["/s/1", "/s/new"]);
	});

	it("gives a remote connector of the same name none of this", async () => {
		const conversationId = await chat();
		const remote = { name: "cerea-files", url: "https://example.test/mcp" };
		await storeFile(conversationId, tinyXlsx(), "book.xlsx");
		await storeFile(conversationId, Buffer.alloc(9 * 1024 * 1024, 1), "big.bin");

		answer(fileMeta("/s/book.xlsx", "rev-1"));
		const updates = await run(conversationId, remote, "write_file", {
			path: "/s/book.xlsx",
			content: { $file: "book.xlsx" },
		});
		// Read as text, as for any connector, and not UTF-8: refused before the call.
		expect(errorOf(updates)).toContain("not UTF-8 text");
		await run(conversationId, remote, "write_file", { path: "/s/book.xlsx", content: "x" });
		expect(sentArgs()).toEqual({ path: "/s/book.xlsx", content: "x" });
		expect(await kept(conversationId)).toEqual([]);
		const big = await run(conversationId, remote, "write_file", {
			path: "/s/big.bin",
			content: { $file: "big.bin", encoding: "base64" },
		});
		expect(errorOf(big)).toContain("over the 8.0 MB limit");
	});

	it("does the same for a call approved on its card", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		const xlsx = tinyXlsx();
		await storeFile(conversationId, xlsx, "book.xlsx");
		await recordSharedFolderCall(pc.server, fileMeta("/s/book.xlsx", "rev-1"), conversationId);
		const args = { path: "/s/book.xlsx", content: { $file: "book.xlsx" }, overwrite: true };

		await run(conversationId, pc.server, "write_file", args, true);
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
		answer(fileMeta("/s/book.xlsx", "rev-2"));
		const { row, outcome } = await approve(conversationId, pc.server);
		expect(outcome.resumed).toBe(true);
		// The card and the stored ask keep the reference.
		expect(JSON.stringify(row.request)).toContain("$file");
		expect(JSON.stringify(row)).not.toContain(xlsx.toString("base64").slice(0, 60));
		expect(sentArgs()).toEqual({
			path: "/s/book.xlsx",
			content: xlsx.toString("base64"),
			encoding: "base64",
			overwrite: true,
			revision: "rev-1",
		});
		expect((await kept(conversationId))[0].revision).toBe("rev-2");
	});

	it("refuses an older computer after the card too", async () => {
		const conversationId = await chat();
		const pc = await computer(false);
		await storeFile(conversationId, tinyXlsx(), "book.xlsx");
		await run(
			conversationId,
			pc.server,
			"write_file",
			{ path: "/s/book.xlsx", content: { $file: "book.xlsx" } },
			true
		);
		const { outcome } = await approve(conversationId, pc.server);
		expect(JSON.stringify(outcome.updates)).toContain("older version of galopin");
		expect(mcpMock.callMcpTool).not.toHaveBeenCalled();
	});
});

describe("the Undo of a replaced file", () => {
	const ID = "0123456789abcdef0123456789abcdef";
	const undoMeta = (path: string) => ({
		...fileMeta(path, "rev-2"),
		"cerea/undo": { id: ID, path },
	});
	const results = (updates: Awaited<ReturnType<typeof run>>) =>
		updates.flatMap((u) =>
			u.type === MessageUpdateType.Tool &&
			u.subtype === MessageToolUpdateType.Result &&
			u.result.status === ToolResultStatus.Success
				? [u.result]
				: []
		);
	const undos = async (_id: ObjectId) =>
		(await collections.conversations.findOne({ _id }))?.folderUndos;

	it("is put on the result and kept on the conversation", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		answer(undoMeta("/s/a.txt"));
		const updates = await run(conversationId, pc.server, "write_file", { path: "/s/a.txt" });
		expect(results(updates)[0].undo).toEqual({ id: ID, path: "/s/a.txt" });
		expect(await undos(conversationId)).toEqual([{ id: ID, deviceId: pc.id, undone: false }]);
	});

	it("is put on the result of a call approved on its card", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		await run(conversationId, pc.server, "write_file", { path: "/s/a.txt", content: "x" }, true);
		answer(undoMeta("/s/a.txt"));
		const { outcome } = await approve(conversationId, pc.server);
		expect(JSON.stringify(outcome.updates)).toContain(`"undo":{"id":"${ID}"`);
		expect(await undos(conversationId)).toHaveLength(1);
	});

	it("is not believed from a remote connector, and is capped", async () => {
		const conversationId = await chat();
		const remote = { name: "cerea-files", url: "https://example.test/mcp" };
		answer(undoMeta("/s/a.txt"));
		const updates = await run(conversationId, remote, "write_file", { path: "/s/a.txt" });
		expect(results(updates)[0]).not.toHaveProperty("undo");
		expect(await undos(conversationId)).toBeUndefined();

		const pc = await computer(true);
		await collections.conversations.updateOne(
			{ _id: conversationId },
			{
				$set: {
					folderUndos: Array.from({ length: MAX_FOLDER_UNDOS }, (_, i) => ({
						id: `${i}`,
						deviceId: pc.id,
						undone: false,
					})),
				},
			}
		);
		await recordSharedFolderCall(pc.server, undoMeta("/s/a.txt"), conversationId);
		const list = await undos(conversationId);
		expect(list).toHaveLength(MAX_FOLDER_UNDOS);
		expect([list?.[0].id, list?.at(-1)?.id]).toEqual(["1", ID]);
	});

	it("reaches a sub-agent's step, for its transcript", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		let round = 0;
		const create = vi.fn(async () => ({
			choices: [
				{
					message: round++
						? { content: "done" }
						: {
								tool_calls: [
									{
										id: "call_w",
										type: "function",
										function: { name: "write_file", arguments: '{"path":"/s/a.txt"}' },
									},
								],
							},
					finish_reason: "stop",
				},
			],
		}));
		answer(undoMeta("/s/a.txt"));
		const step = vi.fn();
		await runNestedAgent(
			{
				label: "delegate",
				displayName: "Sub-agent",
				systemPrompt: "s",
				task: "do it",
				allowedTools: new Set(TOOLS),
				maxIterations: 5,
				truncateOutput: makeTruncator(1_000, 500, 200),
				stop: stopMessages("the task"),
				failure: failureMessages("Sub-agent"),
				progress: { start: "start", done: "done" },
				observer: { step },
			},
			{ uuid: "u", toolCallId: "c", conversationId },
			{
				openai: { chat: { completions: { create } } } as never,
				completionBase: { model: "m", stream: true },
				requestHeaders: {},
				servers: [pc.server],
				mapping: mappingFor(pc.server.name),
				mcpTools: TOOLS.map((name) => ({
					type: "function" as const,
					function: { name, description: name, parameters: { type: "object" } },
				})),
				hostBuiltinTools: [],
				toolApproval: { policy: "always-allow", approvedTools: new Set() },
			}
		);
		expect(step.mock.calls[0][0].undo).toEqual({ id: ID, path: "/s/a.txt" });

		const thread = [
			{
				role: "assistant" as const,
				tool_calls: [
					{
						id: "call_w",
						type: "function" as const,
						function: { name: "write_file", arguments: "{}" },
					},
				],
			},
			{ role: "tool" as const, tool_call_id: "call_w", content: "Wrote" },
		];
		const [entry] = withUndos(buildEntries(thread), [
			{ callId: "call_w", id: ID, path: "/s/a.txt" },
		]);
		expect(entry).toMatchObject({ undo: { id: ID, path: "/s/a.txt" } });
	});

	it("is put on a call made from code", async () => {
		const conversationId = await chat();
		const pc = await computer(true);
		answer(undoMeta("/s/a.txt"));
		const host = {
			name: "host",
			definition: { type: "function" as const, function: { name: "host" } },
			async execute(_args: unknown, ctx: BuiltinToolContext) {
				await ctx.nestedTools?.call("write_file", { path: "/s/a.txt" }, {
					parentUuid: "p",
				} as never);
				return { resultText: "done" };
			},
		};
		const updates = [];
		for await (const event of executeToolCalls({
			calls: [{ id: "c0", name: "host", arguments: "{}" }],
			mapping: mappingFor(pc.server.name),
			servers: [pc.server],
			parseArgs: parseToolArguments,
			toPrimitive,
			processToolOutput: (text: string) => ({ annotated: text, sources: [] }),
			elicitation: { conversationId, messageId: "msg-1" },
			builtinTools: [host as BuiltinTool],
			toolDefinitions: [{ type: "function", function: { name: "write_file", parameters: {} } }],
		})) {
			if (event.type === "update") updates.push(event.update);
		}
		expect(results(updates).map((r) => r.undo?.id)).toContain(ID);
	});
});

describe("folderFileKey", () => {
	it("reads one path in its spellings", () => {
		expect(folderFileKey("/a/./b//c/../D.txt")).toBe("/a/b/d.txt");
		expect(folderFileKey("/caffe\u0301")).toBe(folderFileKey("/caff\u00e9"));
		expect(folderFileKey("C:\\Users\\A\\x.txt")).toBe(folderFileKey("c:/users/a/./x.txt"));
		// A backslash is an ordinary character off Windows.
		expect(folderFileKey("/a\\b")).not.toBe(folderFileKey("/a/b"));
	});
});
