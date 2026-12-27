/**
 * Moving to the background (ADR 0143): a working `delegate` or `research` call becomes a background
 * task and keeps its thread, because the user sent a message or an app asked; the `background`
 * argument starts one at once. Real tools, runner,
 * store and registry over a scripted model.
 */
import { ObjectId } from "mongodb";
import type { OpenAI } from "openai";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { collections, ready } from "#lib/server/database.ts";
import { cleanupTestData, createTestUser } from "#lib/server/api/__tests__/testHelpers.ts";

const flags = vi.hoisted(() => ({ max: 3, access: true }));
vi.mock("#lib/server/backgroundTasks/limits.ts", () => ({
	maxRunningTasksPerUser: () => flags.max,
	backgroundTasksEnabled: () => true,
	DEFAULT_MAX_RUNNING_TASKS_PER_USER: 3,
}));
vi.mock("#lib/server/push/notify.ts", () => ({ notifyUser: vi.fn(async () => ({})) }));
vi.mock("#lib/server/schedules/chatTurn.ts", async (original) => {
	const real = await original<typeof import("#lib/server/schedules/chatTurn.ts")>();
	return {
		...real,
		backgroundToken: async (...args: Parameters<typeof real.backgroundToken>) =>
			flags.access
				? real.backgroundToken(...args)
				: { ok: false, reason: "refused", message: "refused" },
	};
});
const connector = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("#lib/server/mcp/httpClient.ts", async (original) => ({
	...(await original<typeof import("#lib/server/mcp/httpClient.ts")>()),
	callMcpTool: connector.call,
}));
vi.mock("#lib/server/mcp/clientPool.ts", () => ({ getClient: async () => ({}) }));
vi.mock("../../../routes/conversation/+server", () => ({ POST: vi.fn() }));

const { createDelegateTools } =
	await import("#lib/server/textGeneration/builtinTools/delegateTool.ts");
const { requestHandoff } = await import("./liveSubAgents");
const { abortRunsOf } = await import("./runner");
const { MOVED_NOTE } = await import("./handoff");
const { reserveTaskRoom } = await import("./store");
const { wouldMakeWay } = await import("#lib/server/generation/waitingMessages.ts");
const { ringLive } = await import("#lib/server/bus/channels.ts");
import type {
	NestedAgentBuiltinTool,
	NestedAgentDeps,
} from "#lib/server/textGeneration/builtinTools/nestedAgent.ts";
import type {
	BuiltinTool,
	BuiltinToolContext,
} from "#lib/server/textGeneration/builtinTools/types.ts";

type Person = Awaited<ReturnType<typeof createTestUser>>;
let person: Person;

type Reply = { content?: string | null; calls?: Array<{ name: string; args?: object }> };
type Req = {
	messages: Array<{ role: string; content?: unknown }>;
	tools?: Array<{ function: { name: string } }>;
};

function scripted(script: Array<Reply | ((req: Req) => Promise<Reply>)>) {
	let next = 0;
	const requests: Req[] = [];
	const create = vi.fn(async (req: Req, opts?: { signal?: AbortSignal }) => {
		requests.push({ messages: [...req.messages], tools: req.tools && [...req.tools] });
		const step = script[Math.min(next, script.length - 1)];
		next += 1;
		// A real client gives up when its signal aborts, whatever the upstream is doing.
		const aborted = new Promise<never>((_, reject) => {
			if (opts?.signal?.aborted) reject(new Error("aborted"));
			opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
		});
		// Nobody may be racing it when it fires (a call that finished first): not an unhandled rejection.
		aborted.catch(() => undefined);
		const reply = typeof step === "function" ? await Promise.race([step(req), aborted]) : step;
		if (opts?.signal?.aborted) throw new Error("aborted");
		return {
			choices: [
				{
					finish_reason: reply.calls?.length ? "tool_calls" : "stop",
					message: {
						content: reply.content ?? null,
						tool_calls: (reply.calls ?? []).map((call, index) => ({
							id: `call_${next}_${index}`,
							type: "function",
							function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
						})),
					},
				},
			],
			usage: { total_tokens: 10 },
		};
	});
	return { openai: { chat: { completions: { create } } } as unknown as OpenAI, requests };
}

const searchTool = (): BuiltinTool => ({
	name: "web_search",
	definition: {
		type: "function",
		function: { name: "web_search", description: "search", parameters: { type: "object" } },
	},
	execute: async () => ({ resultText: "found: the sky is blue" }),
});

const depsFor = (openai: OpenAI): NestedAgentDeps => ({
	openai,
	completionBase: { model: "m", stream: true },
	requestHeaders: {},
	servers: [],
	mapping: {},
	mcpTools: [],
	hostBuiltinTools: [searchTool()],
	toolApproval: { policy: "always-allow", approvedTools: new Set() },
});

async function seedConversation(owner = person): Promise<ObjectId> {
	const _id = new ObjectId();
	await collections.conversations.insertOne({
		_id,
		userId: owner.user._id,
		title: "Chat",
		model: "m",
		rootMessageId: "r",
		messages: [
			{ id: "r", from: "system", content: "", ancestors: [], children: ["u1"] },
			{ id: "u1", from: "user", content: "hi", ancestors: ["r"], children: ["a1"] },
			{ id: "a1", from: "assistant", content: "ok", ancestors: ["r", "u1"], children: [] },
		],
		createdAt: new Date(),
		updatedAt: new Date(),
	} as never);
	return _id;
}

function toolsFor(deps: NestedAgentDeps, background = true) {
	const tools = createDelegateTools({ models: [], research: true, background });
	for (const tool of tools) (tool as unknown as { bind(d: NestedAgentDeps): void }).bind(deps);
	const by = (name: string): BuiltinTool => {
		const found = tools.find((t) => t.name === name);
		if (!found) throw new Error(`no tool ${name}`);
		return found;
	};
	return { delegate: by("delegate"), research: by("research") };
}

let cardCounter = 0;
const ctxFor = (conversationId: ObjectId, abortSignal?: AbortSignal): BuiltinToolContext => ({
	uuid: `card-${(cardCounter += 1)}`,
	conversationId,
	userId: person.user._id,
	toolCallId: "tc",
	messageId: "a1",
	...(abortSignal ? { abortSignal } : {}),
});

const text = (r: unknown): string =>
	"resultText" in (r as object)
		? (r as { resultText: string }).resultText
		: `ERR ${(r as { error: string }).error}`;

async function until(check: () => Promise<boolean>, ms = 5_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("timed out waiting");
}
const onlyTask = async () => {
	const rows = await collections.backgroundTasks.find({ userId: person.user._id }).toArray();
	return rows.length === 1 ? rows[0] : null;
};

beforeAll(async () => {
	await ready;
});

beforeEach(async () => {
	flags.max = 3;
	flags.access = true;
	connector.call.mockReset();
	await collections.waitingMessages.deleteMany({});
	await collections.subAgentRuns.deleteMany({});
	await cleanupTestData();
	await collections.backgroundTasks.deleteMany({});
	await collections.chatWakes.deleteMany({});
	person = await createTestUser();
});

afterEach(async () => {
	const rows = await collections.backgroundTasks.find({}).toArray();
	await abortRunsOf(rows.map((r) => r.conversationId));
});

describe("moved by an app", () => {
	it.each([
		["the app that moved a web reply's sub-agent", undefined, "app:mover", "app:mover"],
		["the reply's own app, whoever moved it", "app:reply", "app:mover", "app:reply"],
		["no app, for a web reply moved on the web", undefined, undefined, undefined],
	])("holds the task to %s", async (_name, turnApp, mover, kept) => {
		const conversationId = await seedConversation();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { openai, requests } = scripted([async () => (await gate, { content: "never seen" })]);
		const deps = { ...depsFor(openai), ...(turnApp ? { appSession: turnApp } : {}) };
		const { delegate } = toolsFor(deps);
		const ctx = ctxFor(conversationId);

		const call = delegate.execute({ title: "Sky", task: "Find the colour of the sky" }, ctx);
		await until(async () => requests.length >= 1);
		await requestHandoff(ctx.uuid, {
			userId: person.user._id.toString(),
			conversationId: conversationId.toString(),
			...(mover ? { appSession: mover } : {}),
		});
		await call;

		expect((await onlyTask())?.appSession).toBe(kept);
		release();
	});

	it("moves a working delegate call to a task that keeps its thread and finishes on its own", async () => {
		const conversationId = await seedConversation();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { openai, requests } = scripted([
			{ calls: [{ name: "web_search", args: { query: "sky" } }] },
			// The second round is where the user moves it.
			async () => (await gate, { content: "never seen: the in-turn loop was stopped" }),
			// The task's own run starts at once: held too, so that its thread is read before it answers.
			async () => (await gate, { content: "The sky is blue, from the search I had already made." }),
		]);
		const { delegate } = toolsFor(depsFor(openai));
		const ctx = ctxFor(conversationId);

		const call = delegate.execute({ title: "Sky", task: "Find the colour of the sky" }, ctx);
		// The first round is done (its thread is saved); the second is waiting on the model.
		await until(async () => requests.length >= 2);
		const answer = await requestHandoff(ctx.uuid, {
			userId: person.user._id.toString(),
			conversationId: conversationId.toString(),
		});
		expect(answer).toEqual({ ok: true });
		const moved = text(await call);
		expect(moved).toContain("moved to the background");
		expect(moved).toContain("woken");

		const row = await onlyTask();
		expect(row?.title).toBe("Sky");
		expect(row?.originMessageId).toBe("a1");
		// Deleting the task finds the transcript this call left by it.
		expect(row?.movedFrom).toBe(ctx.uuid);
		// The thread it had: the brief, the round it made, its result, then the note.
		expect(row?.thread.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"]);
		expect(row?.thread.at(-1)).toEqual({ role: "user", content: MOVED_NOTE });

		release();
		await until(async () => (await onlyTask())?.state === "done");
		const done = await onlyTask();
		expect(done?.result).toBe("The sky is blue, from the search I had already made.");
		// The task's own request carried the work done in the turn.
		expect(JSON.stringify(requests.at(-1)?.messages)).toContain("found: the sky is blue");
		// The runner marks the task done first and writes the chat wake after it
		// (finishRun, then onBackgroundTaskEnded), so wait for the wake too.
		await until(async () => (await collections.chatWakes.findOne({ conversationId })) !== null);
		const wake = await collections.chatWakes.findOne({ conversationId });
		expect(wake?.tasks?.[0]).toMatchObject({ outcome: "done", originMessageId: "a1" });
	});

	it("keeps the connector tools it had loaded, and not one it was refused", async () => {
		const conversationId = await seedConversation();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { openai, requests } = scripted([
			{ calls: [{ name: "load_tools", args: { connectors: ["maps"] } }] },
			async () => (await gate, { content: "unused" }),
			async () => (await gate, { content: "Found it." }),
		]);
		const connect = (server: string, tool: string) => {
			const name = `${server}_${tool}`;
			deps.mapping[name] = { fnName: name, server, tool } as never;
			deps.mcpTools.push({
				type: "function",
				function: { name, description: name, parameters: { type: "object" } },
			});
		};
		const connectors = { version: 0 };
		const deps: NestedAgentDeps = { ...depsFor(openai), connectors };
		deps.hostBuiltinTools.push({
			name: "load_tools",
			definition: {
				type: "function",
				function: { name: "load_tools", description: "load", parameters: { type: "object" } },
			},
			execute: async () => {
				connect("maps", "find");
				connectors.version += 1;
				return { resultText: "Loaded." };
			},
		});
		// Offered by the turn from the start, and left out of what this helper may use.
		connect("mail", "send");
		const { delegate } = toolsFor(deps);
		const ctx = ctxFor(conversationId);
		const call = delegate.execute(
			{ title: "Find", task: "Find the place on the map", tools: ["load_tools"] },
			ctx
		);
		await until(async () => requests.length >= 2);
		await requestHandoff(ctx.uuid, {
			userId: person.user._id.toString(),
			conversationId: conversationId.toString(),
		});
		await call;

		// Kept with the task, for a later continuation too, and offered to the run at once.
		expect((await onlyTask())?.tools).toEqual(["load_tools", "maps_find"]);
		await until(async () => requests.length >= 3);
		expect(requests[2].tools?.map((t) => t.function.name)).toEqual(["load_tools", "maps_find"]);
		release();
		await until(async () => (await onlyTask())?.state === "done");
	});

	it("a Stop of the turn after the move does not stop the task", async () => {
		const conversationId = await seedConversation();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { openai, requests } = scripted([
			async () => (await gate, { content: "unused" }),
			{ content: "Finished in the background." },
		]);
		const { delegate } = toolsFor(depsFor(openai));
		const turn = new AbortController();
		const ctx = ctxFor(conversationId, turn.signal);
		const call = delegate.execute({ title: "Sky", task: "Find the colour of the sky" }, ctx);
		await until(async () => requests.length >= 1);
		await requestHandoff(ctx.uuid, {
			userId: person.user._id.toString(),
			conversationId: conversationId.toString(),
		});
		await call;
		turn.abort();
		release();
		await until(async () => (await onlyTask())?.state === "done");
		expect((await onlyTask())?.result).toBe("Finished in the background.");
	});

	it("keeps the research preset's prompt for the task", async () => {
		const conversationId = await seedConversation();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { openai, requests } = scripted([
			async () => (await gate, { content: "unused" }),
			{ content: "Researched." },
		]);
		const { research } = toolsFor(depsFor(openai));
		const ctx = ctxFor(conversationId);
		const call = research.execute({ question: "What colour is the sky?" }, ctx);
		await until(async () => requests.length >= 1);
		await requestHandoff(ctx.uuid, {
			userId: person.user._id.toString(),
			conversationId: conversationId.toString(),
		});
		await call;
		release();
		await until(async () => (await onlyTask())?.state === "done");
		expect((await onlyTask())?.preset).toBe("research");
		expect(String(requests.at(-1)?.messages[0].content)).toContain("You are a research agent");
	});

	it("refuses at the limit and lets the call finish in the turn", async () => {
		flags.max = 1;
		const conversationId = await seedConversation();
		await collections.backgroundTasks.insertOne({
			_id: new ObjectId(),
			userId: person.user._id,
			conversationId,
			title: "Busy",
			task: "busy",
			tools: [],
			state: "running",
			thread: [],
			runs: 1,
			runId: "x",
			heartbeatAt: new Date(),
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { openai, requests } = scripted([
			async () => (await gate, { content: "Answer in the turn." }),
		]);
		const { delegate } = toolsFor(depsFor(openai));
		const ctx = ctxFor(conversationId);
		const call = delegate.execute({ title: "Sky", task: "Find the colour of the sky" }, ctx);
		await until(async () => requests.length >= 1);
		const answer = await requestHandoff(ctx.uuid, {
			userId: person.user._id.toString(),
			conversationId: conversationId.toString(),
		});
		expect(answer).toMatchObject({ ok: false, reason: "limit" });
		release();
		expect(text(await call)).toContain("Answer in the turn.");
		expect(await collections.backgroundTasks.countDocuments({ userId: person.user._id })).toBe(1);
	});

	it("is gone for a call that finished, another user's, or another chat's", async () => {
		const conversationId = await seedConversation();
		const otherChat = await seedConversation();
		const stranger = await createTestUser();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { openai, requests } = scripted([async () => (await gate, { content: "Done." })]);
		const { delegate } = toolsFor(depsFor(openai));
		const ctx = ctxFor(conversationId);
		const call = delegate.execute({ title: "Sky", task: "Find the colour of the sky" }, ctx);
		await until(async () => requests.length >= 1);
		const who = { userId: person.user._id.toString(), conversationId: conversationId.toString() };
		expect(
			await requestHandoff(ctx.uuid, { ...who, userId: stranger.user._id.toString() })
		).toEqual({
			ok: false,
			reason: "gone",
		});
		expect(
			await requestHandoff(ctx.uuid, { ...who, conversationId: otherChat.toString() })
		).toEqual({
			ok: false,
			reason: "gone",
		});
		release();
		await call;
		expect(await requestHandoff(ctx.uuid, who)).toEqual({ ok: false, reason: "gone" });
		expect(await collections.backgroundTasks.countDocuments({ userId: person.user._id })).toBe(0);
	});
});

describe("moved by a message the user sends", () => {
	/** A gate the scripted model waits at, and a way to open it. */
	function gate() {
		let open!: () => void;
		const opened = new Promise<void>((resolve) => (open = resolve));
		return { open, opened };
	}

	/** As `addWaitingMessage` stores one, with its doorbell. */
	async function sendMessage(conversationId: ObjectId, over: Record<string, unknown> = {}) {
		const now = new Date();
		const _id = new ObjectId();
		await collections.waitingMessages.insertOne({
			_id,
			id: _id.toString(),
			conversationId,
			userId: person.user._id,
			sessionId: "web",
			waitsFor: "a1",
			state: "waiting",
			fingerprint: "f",
			text: "What did you find?",
			uploads: [],
			files: [],
			abilities: [],
			createdAt: now,
			updatedAt: now,
			...over,
		} as never);
		ringLive({ userId: person.user._id });
		return _id;
	}

	/** A card's activity lines, as it sends them. */
	function withCard(ctx: BuiltinToolContext) {
		const lines: (string | undefined)[] = [];
		const elicitationSink = {
			emit: (update: { type: string; activity?: string }) => {
				if (update.type === "subAgent") lines.push(update.activity);
			},
		};
		return { ctx: { ...ctx, elicitationSink } as unknown as BuiltinToolContext, lines };
	}
	const tasks = () => collections.backgroundTasks.find({ userId: person.user._id }).toArray();
	const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

	/** Deps with one connector tool, `srv_do`. */
	const withConnector = (openai: OpenAI, extra: Partial<NestedAgentDeps> = {}) =>
		({
			...depsFor(openai),
			servers: [{ name: "srv", url: "https://srv.test/mcp" }],
			mapping: { srv_do: { fnName: "srv_do", server: "srv", tool: "do" } },
			mcpTools: [
				{
					type: "function",
					function: { name: "srv_do", description: "do", parameters: { type: "object" } },
				},
			],
			...extra,
		}) as unknown as NestedAgentDeps;

	it("moves every helper of the reply, and tells the model to answer the message", async () => {
		const conversationId = await seedConversation();
		const { open, opened } = gate();
		const { openai, requests } = scripted([async () => (await opened, { content: "Found." })]);
		const { delegate, research } = toolsFor(depsFor(openai));
		const calls = [
			delegate.execute(
				{ title: "Sky", task: "Find the colour of the sky" },
				ctxFor(conversationId)
			),
			research.execute({ question: "What colour is the sea?" }, ctxFor(conversationId)),
		];
		await until(async () => requests.length >= 2);

		await sendMessage(conversationId);
		const results = (await Promise.all(calls)).map(text);

		for (const result of results) {
			expect(result).toContain("moved to the background");
			expect(result).toContain("the user sent a message");
			expect(result).not.toContain("chose to stop waiting");
		}
		expect((await tasks()).map((task) => task.originMessageId)).toEqual(["a1", "a1"]);
		open();
		await until(async () => (await tasks()).every((task) => task.state === "done"));
		// Each result comes back to the chat.
		await until(async () => {
			const wakes = await collections.chatWakes.find({ conversationId }).toArray();
			return wakes.flatMap((wake) => wake.tasks ?? []).length === 2;
		});
		// The room kept for the moves was given back.
		const room = await reserveTaskRoom(person.user._id, 3);
		expect(room).toHaveLength(3);
		room?.forEach((release) => release());
	});

	it("moves a helper that starts when the message waits already", async () => {
		const conversationId = await seedConversation();
		await sendMessage(conversationId);
		const { open, opened } = gate();
		const { openai } = scripted([async () => (await opened, { content: "Found." })]);
		const { delegate } = toolsFor(depsFor(openai));

		const moved = await delegate.execute(
			{ title: "Sky", task: "Find the colour of the sky" },
			ctxFor(conversationId)
		);

		expect(text(moved)).toContain("moved to the background");
		expect((await onlyTask())?.thread[0]).toEqual({
			role: "user",
			content: "Find the colour of the sky",
		});
		open();
	});

	it("leaves it for a message of another reply, or one that was taken back", async () => {
		const conversationId = await seedConversation();
		await sendMessage(conversationId, { waitsFor: "a0" });
		await sendMessage(conversationId, { state: "withdrawn" });
		const { open, opened } = gate();
		const { openai } = scripted([async () => (await opened, { content: "In the reply." })]);
		const { delegate } = toolsFor(depsFor(openai));
		const call = delegate.execute(
			{ title: "Sky", task: "Find the colour of the sky" },
			ctxFor(conversationId)
		);
		await settle();
		open();
		expect(text(await call)).toBe("In the reply.");
		expect(await tasks()).toEqual([]);
	});

	it("moves none when they do not all fit, says so, and moves them once they do", async () => {
		flags.max = 1;
		const conversationId = await seedConversation();
		const { open, opened } = gate();
		const { openai, requests } = scripted([async () => (await opened, { content: "Found." })]);
		const { delegate } = toolsFor(depsFor(openai));
		const cards = [withCard(ctxFor(conversationId)), withCard(ctxFor(conversationId))];
		const calls = cards.map(({ ctx }) =>
			delegate.execute({ title: "Sky", task: "Find the colour of the sky" }, ctx)
		);
		await until(async () => requests.length >= 2);
		const message = await sendMessage(conversationId);
		await until(async () =>
			cards.every(({ lines }) => /most background tasks/.test(lines.at(-1) ?? ""))
		);
		expect(await tasks()).toEqual([]);

		// Taken back: the cards say what they do again.
		await collections.waitingMessages.deleteOne({ _id: message });
		ringLive({ userId: person.user._id });
		await until(async () => cards.every(({ lines }) => !/message waits/.test(lines.at(-1) ?? "")));

		await sendMessage(conversationId);
		await until(async () =>
			cards.every(({ lines }) => /most background tasks/.test(lines.at(-1) ?? ""))
		);
		// A task ended elsewhere: its doorbell makes them look again.
		flags.max = 3;
		ringLive({ userId: person.user._id });
		for (const result of await Promise.all(calls)) {
			expect(text(result)).toContain("moved to the background");
		}
		open();
	});

	it("keeps it in the reply when it could not run on its own later", async () => {
		flags.access = false;
		const conversationId = await seedConversation();
		const { open, opened } = gate();
		const { openai } = scripted([async () => (await opened, { content: "In the reply." })]);
		const { delegate } = toolsFor(depsFor(openai));
		const { ctx, lines } = withCard(ctxFor(conversationId));
		const call = delegate.execute({ title: "Sky", task: "Find the colour of the sky" }, ctx);
		await sendMessage(conversationId);
		await until(async () => /cannot carry on in the background/.test(lines.at(-1) ?? ""));
		open();
		expect(text(await call)).toBe("In the reply.");
		expect(await tasks()).toEqual([]);
	});

	it("lets a connector's call finish and keeps its result: it is not made twice", async () => {
		const conversationId = await seedConversation();
		const { open, opened } = gate();
		connector.call.mockImplementation(async () => {
			await opened;
			return { text: "created ticket 7", content: [] };
		});
		const { openai } = scripted([
			{ calls: [{ name: "srv_do" }] },
			{ content: "Ticket 7 is created." },
		]);
		const { delegate } = toolsFor(withConnector(openai));
		const call = delegate.execute(
			{ title: "Ticket", task: "Create the ticket, then report it" },
			ctxFor(conversationId)
		);
		await until(async () => connector.call.mock.calls.length === 1);
		await sendMessage(conversationId);
		await settle();
		expect(await tasks()).toEqual([]);
		open();
		expect(text(await call)).toContain("moved to the background");
		await until(async () => (await onlyTask())?.state === "done");
		expect(connector.call).toHaveBeenCalledTimes(1);
		expect(JSON.stringify((await onlyTask())?.thread)).toContain("created ticket 7");
	});

	it("keeps its place while a connector's call finishes: a task started meanwhile is refused", async () => {
		flags.max = 1;
		const conversationId = await seedConversation();
		const { open, opened } = gate();
		connector.call.mockImplementation(async () => {
			await opened;
			return { text: "created ticket 7", content: [] };
		});
		const { openai } = scripted([{ calls: [{ name: "srv_do" }] }, { content: "Created." }]);
		const { delegate } = toolsFor(withConnector(openai));
		const call = delegate.execute(
			{ title: "Ticket", task: "Create the ticket, then report it" },
			ctxFor(conversationId)
		);
		await until(async () => connector.call.mock.calls.length === 1);
		await sendMessage(conversationId);
		await until(async () => {
			const room = await reserveTaskRoom(person.user._id, 1);
			room?.forEach((release) => release());
			return room === null;
		});

		const other = await delegate.execute(
			{ title: "Other", task: "Something else entirely", background: true },
			ctxFor(conversationId)
		);
		expect(text(other)).toMatch(/^ERR You already have 1 background tasks/);
		open();
		expect(text(await call)).toContain("moved to the background");
		expect((await tasks()).map((task) => task.title)).toEqual(["Ticket"]);
	});

	it("does not move after a Stop that came while the call finished", async () => {
		const conversationId = await seedConversation();
		const { open, opened } = gate();
		connector.call.mockImplementation(async () => {
			await opened;
			return { text: "done", content: [] };
		});
		const { openai } = scripted([{ calls: [{ name: "srv_do" }] }, { content: "Done." }]);
		const { delegate } = toolsFor(withConnector(openai));
		const turn = new AbortController();
		const call = delegate.execute(
			{ title: "Do", task: "Do it, then report it" },
			ctxFor(conversationId, turn.signal)
		);
		await until(async () => connector.call.mock.calls.length === 1);
		await sendMessage(conversationId);
		await settle();
		turn.abort();
		open();
		expect(text(await call)).toBe("ERR Aborted by user");
		expect(await tasks()).toEqual([]);
	});

	it("goes on in the reply when the message could not be sent now", async () => {
		const conversationId = await seedConversation();
		const { open, opened } = gate();
		const { openai } = scripted([async () => (await opened, { content: "In the reply." })]);
		let may = false;
		const asked = vi.fn();
		const { delegate } = toolsFor({
			...depsFor(openai),
			wouldMakeWay: async () => {
				asked();
				// The real check: this sender's own sign-in, or nobody's.
				const locals = may ? { ...person.locals, sessionId: "web" } : undefined;
				return wouldMakeWay(conversationId, "a1", { locals });
			},
		});
		const call = delegate.execute(
			{ title: "Sky", task: "Find the colour of the sky" },
			ctxFor(conversationId)
		);
		await sendMessage(conversationId);
		await until(async () => asked.mock.calls.length > 0);
		await settle();
		expect(await tasks()).toEqual([]);

		may = true;
		ringLive({ userId: person.user._id });
		expect(text(await call)).toContain("moved to the background");
		open();
	});

	it("cuts off a read, which the task makes again", async () => {
		const conversationId = await seedConversation();
		const { openai } = scripted([
			{ calls: [{ name: "web_search", args: { query: "sky" } }] },
			{ calls: [{ name: "web_search", args: { query: "sky" } }] },
			{ content: "Blue." },
		]);
		const deps = depsFor(openai);
		let searches = 0;
		deps.hostBuiltinTools[0].execute = async (_args, ctx) => {
			searches += 1;
			if (searches > 1) return { resultText: "blue" };
			await new Promise((resolve) => ctx.abortSignal?.addEventListener("abort", resolve));
			return { error: "aborted" };
		};
		const { delegate } = toolsFor(deps);
		const call = delegate.execute(
			{ title: "Sky", task: "Find the colour of the sky" },
			ctxFor(conversationId)
		);
		await until(async () => searches === 1);
		await sendMessage(conversationId);
		expect(text(await call)).toContain("moved to the background");
		await until(async () => (await onlyTask())?.state === "done");
		const thread = (await onlyTask())?.thread ?? [];
		expect(thread.map((m) => m.role)).toEqual(["user", "user", "assistant", "tool", "assistant"]);
		expect(JSON.stringify(thread)).not.toContain("aborted");
	});

	it("moves a helper that carries on after an approval, with its brief", async () => {
		const conversationId = await seedConversation();
		const { open, opened } = gate();
		connector.call.mockResolvedValue({ text: "done it", content: [] });
		const { openai } = scripted([
			{ calls: [{ name: "srv_do" }] },
			async () => (await opened, { content: "never seen" }),
			{ content: "All done." },
		]);
		const { delegate } = toolsFor(
			withConnector(openai, {
				toolApproval: { policy: "manual", approvedTools: new Set(), relay: true },
			})
		);
		const { ctx } = withCard(ctxFor(conversationId));
		const brief = "Do it, then report what happened";
		expect(await delegate.execute({ title: "Do", task: brief }, ctx)).toEqual({
			awaitingInput: true,
		});
		const run = await collections.subAgentRuns.findOne({ conversationId });
		if (!run) throw new Error("no paused run");
		await sendMessage(conversationId);

		const resumed = await (delegate as NestedAgentBuiltinTool).resumeRun?.(
			{ ...run, decision: { allow: true } },
			ctx
		);

		expect(text(resumed)).toContain("moved to the background");
		// What the user allowed ran, once, before it moved.
		expect(connector.call).toHaveBeenCalledTimes(1);
		const task = await onlyTask();
		expect(task?.task).toBe(brief);
		expect(JSON.stringify(task?.thread)).toContain("done it");
		open();
	});

	it("does not stop to ask for an approval once it is to move", async () => {
		const conversationId = await seedConversation();
		await sendMessage(conversationId);
		const read = gate();
		connector.call.mockImplementation(
			async () => (await read.opened, { text: "read", content: [] })
		);
		const { openai } = scripted([
			{ calls: [{ name: "srv_read" }, { name: "srv_do" }] },
			{ content: "Could not do it." },
		]);
		const deps = withConnector(openai, {
			toolApproval: { policy: "manual", approvedTools: new Set(["srv:read"]), relay: true },
		});
		deps.mapping.srv_read = { fnName: "srv_read", server: "srv", tool: "read" } as never;
		deps.mcpTools.push({
			type: "function",
			function: { name: "srv_read", description: "read", parameters: { type: "object" } },
		});
		// No room yet: it moves while the first call of the round runs.
		flags.max = 0;
		const { delegate } = toolsFor(deps);
		const { ctx } = withCard(ctxFor(conversationId));
		const call = delegate.execute({ title: "Do", task: "Read it, then do it" }, ctx);
		await until(async () => connector.call.mock.calls.length === 1);
		flags.max = 3;
		ringLive({ userId: person.user._id });
		await settle();
		read.open();

		expect(text(await call)).toContain("moved to the background");
		expect(await collections.subAgentRuns.countDocuments({ conversationId })).toBe(0);
		expect(connector.call).toHaveBeenCalledTimes(1);
		expect(JSON.stringify((await onlyTask())?.thread)).toContain("Not run: you were moved");
	});
});

describe("the background argument", () => {
	it("starts a delegate call as a task at once, with no in-turn run", async () => {
		const conversationId = await seedConversation();
		const { openai, requests } = scripted([{ content: "Done in the background." }]);
		const { delegate } = toolsFor(depsFor(openai));
		const started = text(
			await delegate.execute(
				{ title: "Sky", task: "Find the colour of the sky", background: true },
				ctxFor(conversationId)
			)
		);
		expect(started).toContain("Started background task");
		await until(async () => (await onlyTask())?.state === "done");
		expect(requests).toHaveLength(1);
		expect((await onlyTask())?.thread.map((m) => m.role)).toEqual(["user", "assistant"]);
	});

	it("starts a research call as a research task", async () => {
		const conversationId = await seedConversation();
		const { openai } = scripted([{ content: "Researched." }]);
		const { research } = toolsFor(depsFor(openai));
		await research.execute(
			{ question: "What colour is the sky?", background: true },
			ctxFor(conversationId)
		);
		expect((await onlyTask())?.preset).toBe("research");
	});

	it("is not offered where background tasks are not", () => {
		const { openai } = scripted([{ content: "x" }]);
		const { delegate, research } = toolsFor(depsFor(openai), false);
		const props = (tool: BuiltinTool) =>
			Object.keys(
				(tool.definition.function.parameters as { properties: Record<string, unknown> }).properties
			);
		expect(props(delegate)).not.toContain("background");
		expect(props(research)).not.toContain("background");
		const on = toolsFor(depsFor(openai), true);
		expect(props(on.delegate)).toContain("background");
	});
});
