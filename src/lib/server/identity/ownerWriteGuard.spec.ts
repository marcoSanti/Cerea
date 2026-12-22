/**
 * With the re-key on, and in the `done` state, no planned collection receives an `ObjectId` owner for
 * a user who has a gateway id, through the write paths driven here. The check is on the driver
 * (`ownerWriteGuard.testHelpers.ts`), so it does not depend on what a path's types say. It covers
 * only the paths listed; `seen` pins which collections that is.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

vi.mock("#lib/server/identity/gatewayLogin.ts", async (original) => ({
	...(await original<typeof import("#lib/server/identity/gatewayLogin.ts")>()),
	isGatewayPreset: () => true,
}));
vi.mock("#lib/server/schedules/limits.ts", async (original) => ({
	...(await original<typeof import("#lib/server/schedules/limits.ts")>()),
	schedulesEnabled: () => true,
}));

const dbm = await import("#lib/server/database.ts");
const h = await import("./restPersonKey.testHelpers.ts");
const { installOwnerWriteGuard } = await import("./ownerWriteGuard.testHelpers.ts");
const { PERSON_KEY_PLAN } = await import("./personKeyPlan.ts");
await import("#lib/server/schedules/chatScheduleExecutor.ts");
const schedules = await import("#lib/server/schedules/store.ts");
const grants = await import("#lib/server/schedules/grants.ts");
const runTokens = await import("#lib/server/runTools/runToken.ts");
const audit = await import("#lib/server/code/audit.ts");
const relay = await import("#lib/server/code/relay/limits.ts");
const relayTickets = await import("#lib/server/code/relay/tickets.ts");
const tasks = await import("#lib/server/backgroundTasks/store.ts");
const skills = await import("#lib/server/skills/service.ts");
const settings = await import("#lib/server/settingsStore.ts");
const review = await import("#lib/server/agentReview.ts");
const marks = await import("#lib/server/code/reviewMarks.ts");
const pairing = await import("#lib/server/code/appPairing.ts");
const origins = await import("#lib/server/code/messageOrigins.ts");
const chatWake = await import("#lib/server/code/chatWake.ts");
const files = await import("#lib/server/transfer/fileRegistry.ts");
const toolRuns = await import("#lib/server/tools/runs.ts");
const userKeys = await import("#lib/server/mcp/userKeys.ts");
const switches = await import("#lib/server/mcp/deploymentModes.ts");

type Person = import("./restPersonKey.testHelpers.ts").Person;
let a: Person;
let guard: ReturnType<typeof installOwnerWriteGuard>;

beforeAll(async () => {
	await dbm.ready;
}, 60_000);
beforeEach(async () => {
	a = await h.seedUser("gw-a");
	await h.enableRekey();
	await h.finishRekey();
	guard = installOwnerWriteGuard();
});
afterEach(async () => {
	guard.restore();
	await h.disableRekey();
});
afterAll(() => vi.restoreAllMocks());

/** Every write path driven, each with the account id the signed-in request would hold. */
async function drive(userId: ObjectId) {
	const conversationId = new ObjectId();
	await dbm.collections.conversations.insertOne({
		_id: conversationId,
		userId: a.gatewayUserId,
		title: "t",
		model: "m",
		messages: [],
	} as never);
	const deviceId = new ObjectId().toString();
	const sessionId = "ses_1";
	await grants.saveGrant(userId, { access_token: "a", refresh_token: "r" } as never);
	await schedules.createSchedule(userId, {
		name: "s",
		kind: "chat",
		prompt: "p",
		recurrence: { type: "weekly", day: 1, at: "08:00" },
		timezone: "UTC",
		target: { mode: "continue", conversationId: conversationId.toString() },
	});
	await runTokens.mintRunToken({ userId, deviceId, sessionId, rootSessionId: sessionId });
	await audit.recordCodeAuditRow(userId, { action: "code.command" } as never);
	await relay.noteAsk(userId, deviceId);
	await relay.takeList(userId, deviceId);
	await relay.writeLedger(userId, deviceId, sessionId, 1, 0);
	await relayTickets.recordTicket({
		userId,
		deviceId,
		requestId: "r1",
		callerSessionId: sessionId,
		hash: "h",
		facts: {} as never,
	});
	await tasks.createTask({
		userId,
		conversationId,
		title: "t",
		task: "t",
		tools: [],
		budgets: {} as never,
	});
	await skills.createSkill(userId, "---\nname: guard\ndescription: d\n---\nbody");
	await settings.updateSettings({ userId }, { $set: { updatedAt: new Date() } }, { upsert: true });
	await review.saveUserReviewSettings(userId, {});
	await marks.saveReviewMark(userId, deviceId, sessionId, {
		turn: 1,
		path: "a.ts",
		marks: [],
	} as never);
	await pairing.mintAppPairing(userId, "machine-0001");
	await origins.recordPromptOrigin({ userId, deviceId, sessionId }, "m1", { origin: "typed" });
	await chatWake.rememberChat(userId, {
		deviceId,
		sessionId,
		conversationId,
		workspaceId: "w",
		title: "t",
		machine: "m",
		workspace: "w",
	});
	await files.registerVersion({
		userId,
		scope: { kind: "agentSession", deviceId, sessionId },
		path: "a.txt",
		provenance: "agent" as never,
		version: { sha256: "0".repeat(64), size: 1, mime: "text/plain", at: new Date() } as never,
	});
	await toolRuns.createToolRun({
		userId,
		tool: "ocr" as never,
		name: "a.txt",
		mime: "text/plain",
		bytes: new Uint8Array([1]),
		options: {},
		payload: { text: "x" },
	});
	await userKeys.storeUserKey({ _id: new ObjectId() } as never, userId, "key");
	await switches.setSwitch(userId, "connector:x", false);
}

describe("with the re-key on", () => {
	it("no write path stores an account id as an owner", async () => {
		await drive(a._id);
		expect([...guard.violations]).toEqual([]);
		const planned = new Set(
			Object.values(PERSON_KEY_PLAN).flatMap((e) =>
				Array.isArray(e) ? e.map((t) => `${t.collection}.${t.field}`) : []
			)
		);
		expect([...guard.seen].filter((s) => planned.has(s)).sort()).toEqual([
			"agentReviewUserSettings.userId",
			"agentSessionChats.userId",
			"backgroundTasks.userId",
			"codeAppPairings.userId",
			"codeAudit.userId",
			"codeMessageOrigins.userId",
			"codeRelayEvents.userId",
			"codeRelayLedger.userId",
			"codeRelayTickets.userId",
			"codeReviewMarks.userId",
			"codeRunTokens.userId",
			"connectorSwitches.userId",
			"conversations.userId",
			"fileRegistry.userId",
			"mcpTokens.userId",
			"scheduleCounts._id",
			"scheduleGrants.userId",
			"schedules.userId",
			"settings.userId",
			"skills.userId",
			"toolRuns.userId",
		]);
	});

	it("catches an application write that stores one", async () => {
		// `writeOwnerKey` as the identity function stands for a path that forgets it.
		const personKey = await import("./personKey.ts");
		vi.spyOn(personKey, "writeOwnerKey").mockImplementationOnce(async (owner) => owner);
		await relay.noteAsk(a._id, "d");
		expect([...guard.violations]).toEqual([
			expect.stringContaining(
				"codeRelayEvents.userId written by src/lib/server/code/relay/limits.ts"
			),
		]);
	});
});
