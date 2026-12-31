/**
 * What makes sessions on Auto get the current map: a computer connecting (which is how one that was
 * offline, or every one after an upgrade, gets it) and the administrator's switch.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("#lib/server/codeEnabled.ts", async (original) => ({
	...(await original<typeof import("#lib/server/codeEnabled.ts")>()),
	codeAgentsEnabled: () => true,
	codeAgentsAllowedFor: async () => true,
}));
vi.mock("#lib/server/admin.ts", async (original) => ({
	...(await original<typeof import("#lib/server/admin.ts")>()),
	requireAdmin: async () => ({ email: "admin@example.org" }),
}));

const database = await import("#lib/server/database.ts");
const { ready } = database;
const db = () => database.collections;
const { autoClassMap, saveUserReviewSettings, setDeploymentReviewEnabled } =
	await import("#lib/server/agentReview.ts");
const { autoPolicy } = await import("#lib/types/AgentReview.ts");
const { startAutoMapSync } = await import("./resend.ts");
const { PUT } = await import("../../../routes/api/v2/admin/agent-review/+server.ts");
const { twoUsers } = await import("#lib/server/api/v3/__tests__/apiHarness.ts");
const { fakeComputers, fakeSession } =
	await import("#lib/server/api/v3/__tests__/fakeComputers.ts");

let computers: Awaited<ReturnType<typeof fakeComputers>>;
let stop: () => void;

beforeAll(async () => {
	await ready;
	computers = await fakeComputers();
	stop = startAutoMapSync();
}, 30_000);
afterAll(async () => {
	stop();
	await computers.stop();
});
afterEach(async () => {
	await computers.closeMachines();
	await db().agentReviewUserSettings.deleteMany({});
	await db().agentReviewConfig.deleteMany({});
});

/** An earlier release's map: commands ran with nobody judging them. */
const OLD = { edit: "run", command: "run" };

describe("the Auto map follows", () => {
	it("a computer connecting, and then the administrator's switch", async () => {
		const { owner } = await twoUsers();
		await setDeploymentReviewEnabled(true);
		await saveUserReviewSettings(owner.user._id, { decisionModelId: "judge" });
		const sent: unknown[] = [];
		const c = await computers.machine(owner, {
			machine: { capabilities: { secretRules: true } },
		});
		// The same computer comes back, with a session left on Auto.
		await c.reconnect((m) => {
			m.model.sessions.push(
				fakeSession(c.sessionId, { permissionMode: "ask", autoClasses: OLD }) as never
			);
			m.onOp("session.setPermissionMode", (args: unknown) => {
				const { autoClasses } = args as { autoClasses: unknown };
				Object.assign(m.model.sessions[0], { autoClasses });
				sent.push(autoClasses);
				return {};
			});
		});
		await vi.waitFor(() => expect(sent).toEqual([autoClassMap(autoPolicy(true))]), 10_000);

		await PUT({
			locals: {},
			request: new Request("http://localhost/x", {
				method: "PUT",
				body: JSON.stringify({ enabled: false }),
			}),
		} as never);
		// Without a model, outside access follows the secret rules on a computer that reads them.
		await vi.waitFor(() => expect(sent[1]).toEqual(autoClassMap(autoPolicy(false))), 10_000);
	});
});
