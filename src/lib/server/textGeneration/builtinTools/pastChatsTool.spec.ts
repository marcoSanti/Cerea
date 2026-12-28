/**
 * `search_past_chats` (ADR 0139): when it is offered, what it searches and as whom, that it never
 * returns the chat it is called from, the shape of its result and the fence around it. The store is a
 * stand-in that honours the filters the tool passes (a real search needs Postgres; the filters
 * themselves are exercised there, in `projectFilesIngest.spec.ts`); the project, the conversations and the
 * gating are real.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const { searchBaseMock, knowledge } = vi.hoisted(() => ({
	searchBaseMock: vi.fn(),
	knowledge: { on: true },
}));

vi.mock("#lib/server/knowledgeEnabled.ts", () => ({ knowledgeEnabled: () => knowledge.on }));
vi.mock("#lib/server/knowledge/service.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/server/knowledge/service.ts")>()),
	searchBase: searchBaseMock,
}));

import { collections, ready } from "#lib/server/database.ts";
import { projectForPastChats } from "#lib/server/projects.ts";
import type { Project } from "#lib/types/Project.ts";
import { getEnabledBuiltinTools } from "./index";
import {
	createPastChatsBuiltins,
	NO_PAST_CHAT_MATCH,
	SEARCH_PAST_CHATS_TOOL_NAME,
} from "./pastChatsTool";

beforeAll(async () => {
	await ready;
}, 30000);

const ownerId = new ObjectId();
const memberId = new ObjectId();
const projectId = new ObjectId();
const spaceId = new ObjectId();
const currentChat = new ObjectId();
const ownChat = new ObjectId();
const otherChat = new ObjectId();
const goneChat = new ObjectId();

const project = (over: Partial<Project> = {}) =>
	({
		_id: projectId,
		userId: ownerId,
		name: "IT management",
		instructions: "",
		knowledgeBaseIds: [],
		indexPastChats: true,
		memoryBaseId: spaceId.toString(),
		retrievalLimit: 6,
		shares: [{ kind: "user", email: "member@example.org", createdAt: new Date() }],
		createdAt: new Date(),
		updatedAt: new Date(),
		...over,
	}) as never as Project;

const hit = (id: ObjectId, text: string, title = "stored title") => ({
	document_id: "d",
	chunk_id: "c",
	ordinal: 0,
	score: 0.5,
	text,
	title,
	source_ref: `chat:conversation:${id.toString()}`,
});

const caller = (userId: ObjectId) => ({ userId, email: null, groups: [], isAdmin: false });
const ctx = (userId: ObjectId) =>
	({ uuid: "u", toolCallId: "t", userId, conversationId: currentChat }) as never;

function tool(p: Project, userId = memberId) {
	const [found] = createPastChatsBuiltins({ project: p, caller: caller(userId), token: "tok" });
	return found;
}

beforeEach(async () => {
	searchBaseMock.mockReset();
	knowledge.on = true;
	await collections.projects.deleteMany({});
	await collections.conversations.deleteMany({});
	await collections.vectorStores.deleteMany({});
	await collections.projects.insertOne(project() as never);
	await collections.vectorStores.insertOne({
		_id: spaceId,
		name: "space",
		ownerId,
		embeddingModel: "e",
		dimensions: 384,
		chunkChars: 100,
		chunkOverlap: 0,
		shares: [],
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
	const row = (_id: ObjectId, userId: ObjectId, title: string, updatedAt: string) => ({
		_id,
		userId,
		title,
		projectId,
		updatedAt: new Date(updatedAt),
		createdAt: new Date(updatedAt),
		messages: [],
	});
	await collections.conversations.insertMany([
		row(ownChat, memberId, "NAS mount fix", "2026-12-01T10:00:00Z"),
		row(currentChat, memberId, "This chat", "2026-12-06T10:00:00Z"),
		row(otherChat, ownerId, "Backup plan", "2026-12-05T10:00:00Z"),
	] as never);
});

describe("which chats are offered the tool", () => {
	const locals = (id: ObjectId, email: string) =>
		({ user: { _id: id, email }, token: "t" }) as unknown as App.Locals;

	it("is offered to a member of a project that indexes its chats, with knowledge on", async () => {
		expect(await projectForPastChats(projectId, locals(ownerId, "o@example.org"))).toBeDefined();
	});

	it("is not offered with the switch off, knowledge off, no project, or no user", async () => {
		await collections.projects.updateOne({ _id: projectId }, { $set: { indexPastChats: false } });
		expect(await projectForPastChats(projectId, locals(ownerId, "o@example.org"))).toBeUndefined();
		await collections.projects.updateOne({ _id: projectId }, { $set: { indexPastChats: true } });
		knowledge.on = false;
		expect(await projectForPastChats(projectId, locals(ownerId, "o@example.org"))).toBeUndefined();
		knowledge.on = true;
		expect(await projectForPastChats(undefined, locals(ownerId, "o@example.org"))).toBeUndefined();
		expect(await projectForPastChats(projectId, undefined)).toBeUndefined();
	});

	it("is wired into getEnabledBuiltinTools by pastChats only, and stays within the description budget", () => {
		const conv = { _id: currentChat } as never;
		const without = getEnabledBuiltinTools({ conv, token: "tok" }).map((t) => t.name);
		const withTool = getEnabledBuiltinTools({
			conv,
			token: "tok",
			pastChats: { project: project(), caller: caller(memberId) },
		});
		expect(without).not.toContain(SEARCH_PAST_CHATS_TOOL_NAME);
		const found = withTool.find((t) => t.name === SEARCH_PAST_CHATS_TOOL_NAME);
		expect(found).toBeDefined();
		expect(found?.definition.function.description?.length).toBeLessThan(1200);
	});
});

describe("search_past_chats", () => {
	it("names only the user's own chats, never the current one, and reads as the space's owner", async () => {
		searchBaseMock.mockResolvedValue({ data: [] });
		await tool(project()).execute({ query: "nas mount" }, ctx(memberId));
		const [base, readAs, token, body, opts] = searchBaseMock.mock.calls[0];
		expect(base).toBe(spaceId.toString());
		// The space is the owner's own: read as the owner, whoever asks (as the per-turn search did).
		expect(readAs.userId.toString()).toBe(ownerId.toString());
		expect(token).toBe("tok");
		expect(body).toMatchObject({ query: "nas mount" });
		expect(opts).toEqual({
			onlySourceRefs: [`chat:conversation:${ownChat.toString()}`],
		});
	});

	it("reads a legacy space, one the owner does not own, as the reader", async () => {
		await collections.vectorStores.updateOne({ _id: spaceId }, { $set: { ownerId: memberId } });
		searchBaseMock.mockResolvedValue({ data: [] });
		await tool(project()).execute({ query: "x" }, ctx(memberId));
		expect(searchBaseMock.mock.calls[0][1].userId.toString()).toBe(memberId.toString());
	});

	it("bounds the limit to 1-8 and defaults to 5", async () => {
		searchBaseMock.mockResolvedValue({ data: [] });
		const sizes: number[] = [];
		for (const limit of [undefined, 0, 100, 3]) {
			await tool(project()).execute(
				{ query: "x", ...(limit === undefined ? {} : { limit }) },
				ctx(memberId)
			);
			sizes.push(searchBaseMock.mock.calls.at(-1)?.[3].max_num_results);
		}
		expect(sizes).toEqual([5, 1, 8, 3]);
	});

	it("returns title, date, link and passage, fenced as retrieved content", async () => {
		searchBaseMock.mockResolvedValue({
			data: [hit(ownChat, "We ran mount -a after fixing fstab.")],
		});
		const result = await tool(project()).execute({ query: "nas mount" }, ctx(memberId));
		const text = (result as { resultText: string }).resultText;
		expect(text).toContain("[Passages retrieved from this project's past chats");
		expect(text).toContain("## NAS mount fix (2026-12-01)");
		expect(text).toContain(`/conversation/${ownChat.toString()}`);
		expect(text).toContain("We ran mount -a after fixing fstab.");
		expect(text).toContain("[End of the retrieved passages.");
	});

	it("never returns a chat of another member or a deleted one, whatever the store answers", async () => {
		searchBaseMock.mockResolvedValue({
			data: [
				hit(otherChat, "Nightly backup runs at 02:00."),
				hit(goneChat, "From a deleted chat."),
			],
		});
		expect(await tool(project()).execute({ query: "backup" }, ctx(memberId))).toEqual({
			resultText: NO_PAST_CHAT_MATCH,
		});
	});

	it("does not give the project's owner a member's chats either", async () => {
		searchBaseMock.mockResolvedValue({ data: [hit(ownChat, "We ran mount -a.")] });
		expect(await tool(project(), ownerId).execute({ query: "mount" }, ctx(ownerId))).toEqual({
			resultText: NO_PAST_CHAT_MATCH,
		});
		expect(searchBaseMock.mock.calls[0][4]).toEqual({
			onlySourceRefs: [`chat:conversation:${otherChat.toString()}`],
		});
	});

	it("searches nothing for a member with no other chat in the project", async () => {
		const newcomer = new ObjectId();
		expect(await tool(project(), newcomer).execute({ query: "x" }, ctx(newcomer))).toEqual({
			resultText: NO_PAST_CHAT_MATCH,
		});
		expect(searchBaseMock).not.toHaveBeenCalled();
	});

	it("says so briefly when nothing matched", async () => {
		searchBaseMock.mockResolvedValue({ data: [] });
		expect(await tool(project()).execute({ query: "x" }, ctx(memberId))).toEqual({
			resultText: NO_PAST_CHAT_MATCH,
		});
	});

	it("refuses an empty query and answers a project without a space as no match", async () => {
		expect(await tool(project()).execute({ query: "  " }, ctx(memberId))).toHaveProperty("error");
		await collections.projects.updateOne({ _id: projectId }, { $unset: { memoryBaseId: "" } });
		expect(
			await tool(project({ memoryBaseId: undefined })).execute({ query: "x" }, ctx(memberId))
		).toEqual({
			resultText: NO_PAST_CHAT_MATCH,
		});
		expect(searchBaseMock).not.toHaveBeenCalled();
	});
});

describe("search_knowledge", () => {
	const scope = (over: Record<string, unknown> = {}) =>
		({
			project: project(),
			bases: ["b1b1b1b1b1b1b1b1b1b1b1b1", spaceId.toString()],
			spaceId: spaceId.toString(),
			...over,
		}) as never;

	async function run(args: Record<string, unknown>, userId = memberId, sc = scope()) {
		const { createKnowledgeSearchBuiltins } = await import("./knowledgeSearchTool");
		const [found] = createKnowledgeSearchBuiltins({
			scope: sc,
			caller: caller(userId),
			token: "tok",
		});
		return found.execute(args, ctx(userId));
	}

	beforeEach(async () => {
		await collections.vectorStores.insertOne({
			_id: new ObjectId("b1b1b1b1b1b1b1b1b1b1b1b1"),
			name: "Field notes",
			ownerId: memberId,
			embeddingModel: "e",
			dimensions: 384,
			chunkChars: 100,
			chunkOverlap: 0,
			shares: [],
			createdAt: new Date(),
			updatedAt: new Date(),
		} as never);
	});

	it("is offered by getEnabledBuiltinTools only with a knowledgeSearch scope", () => {
		const conv = { _id: currentChat } as never;
		expect(getEnabledBuiltinTools({ conv, token: "tok" }).map((t) => t.name)).not.toContain(
			"search_knowledge"
		);
		const offered = getEnabledBuiltinTools({
			conv,
			token: "tok",
			knowledgeSearch: { scope: scope(), caller: caller(memberId) },
		}).find((t) => t.name === "search_knowledge");
		expect(offered?.definition.function.description?.length).toBeLessThan(1200);
	});

	it("searches the project space as its owner and other bases as the reader, never transcripts", async () => {
		searchBaseMock.mockImplementation(async (id: string) => ({
			data: [
				{ ...hit(ownChat, "chat words"), title: "a chat" },
				{
					...hit(
						ownChat,
						id === spaceId.toString() ? "Ferry leaves at nine." : "Pump 3 is the spare."
					),
					source_ref: null,
					title: id === spaceId.toString() ? "ferry.md" : "pumps.md",
				},
			],
		}));
		const result = (await run({ query: "ferry" })) as { resultText: string };
		const callers = new Map(
			searchBaseMock.mock.calls.map((c) => [
				c[0] as string,
				(c[1] as { userId: ObjectId }).userId.toString(),
			])
		);
		expect(callers.get(spaceId.toString())).toBe(ownerId.toString());
		expect(callers.get("b1b1b1b1b1b1b1b1b1b1b1b1")).toBe(memberId.toString());
		for (const c of searchBaseMock.mock.calls) {
			expect(c[4]).toEqual(
				c[0] === spaceId.toString() ? { excludeSourceRefPrefix: "chat:conversation:" } : undefined
			);
		}
		expect(result.resultText).toContain("[Passages retrieved from this chat's knowledge");
		expect(result.resultText).toContain("## ferry.md (Project files)");
		expect(result.resultText).toContain("## pumps.md (Field notes)");
		expect(result.resultText).not.toContain("chat words");
	});

	it("limits the search to one base by name or id", async () => {
		searchBaseMock.mockResolvedValue({ data: [] });
		expect(await run({ query: "x", base: "field NOTES" })).toEqual({
			resultText: "Nothing in this chat's files or knowledge bases matched.",
		});
		expect(searchBaseMock.mock.calls.map((c) => c[0])).toEqual(["b1b1b1b1b1b1b1b1b1b1b1b1"]);
		searchBaseMock.mockClear();
		await run({ query: "x", base: spaceId.toString() });
		expect(searchBaseMock.mock.calls.map((c) => c[0])).toEqual([spaceId.toString()]);
	});

	it("refuses an empty query", async () => {
		expect(await run({ query: " " })).toHaveProperty("error");
	});
});
