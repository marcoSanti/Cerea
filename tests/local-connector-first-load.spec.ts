/**
 * Loading a local connector from a chat (owner report, 2026-12-16), against a real
 * `galopin run --connectors-only` paired to the app: a small stdio MCP server from its
 * `mcp.json`, and the built-in `cerea-files`. The scripted model calls `load_tools` and the
 * answer it got is read back. A connector that works loads on the first call; one that cannot
 * says why in a class of words, and galopin's own log names the connector and the reason (an
 * empty log was the finding).
 */
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { ObjectId } from "mongodb";
import { test, expect, E2E_APP_URL } from "./fixtures";
import { seedUser, startMachine, type Machine } from "./machineHarness";

const SERVER = fileURLToPath(new URL("./stdio-mcp-server.mjs", import.meta.url));

test.describe("loading a local connector from the chat", () => {
	test.describe.configure({ timeout: 180_000 });
	let machine: Machine | null = null;
	test.afterEach(async () => {
		await machine?.stop();
		machine = null;
	});

	type Case = {
		title: string;
		/** Probe behaviour of the demo server, "files" for the built-in connector, "missing" for a command that is not there. */
		kind: "silent-error" | "files" | "missing" | "exit";
		expectReason: RegExp;
		expectLog?: RegExp;
	};
	const cases: Case[] = [
		{
			title: "a stdio server loads on the first call",
			kind: "silent-error",
			expectReason: /^Loaded demo/,
		},
		{
			title: "cerea-files loads on the first call",
			kind: "files",
			expectReason: /^Loaded cerea-files/,
		},
		{
			title: "a command that is not there says it did not start, and galopin logs it",
			kind: "missing",
			expectReason: /could not be loaded \(it did not start \(the command was not found/,
			expectLog: /demo: could not open a channel \(unavailable\): cannot start demo/,
		},
		{
			title: "a server that exits as it starts says so, and galopin logs the exit",
			kind: "exit",
			expectReason: /could not be loaded \(it exited as it started\)/,
			expectLog: /demo: stopped \(channel ch_[0-9a-f]+, crashed: exit status 1\)/,
		},
	];

	for (const c of cases) {
		test(c.title, async ({ page, db, session, mockOpenAI }) => {
			const sub = `e2e-${randomUUID()}`;
			const userId = await seedUser(db, session.sessionId, sub);
			const files = c.kind === "files";
			const name = files ? "cerea-files" : "demo";
			machine = await startMachine({
				sub,
				connectorsOnly: true,
				...(files
					? { sharedFolder: tmpdir() }
					: {
							mcpServers: {
								demo:
									c.kind === "missing"
										? { command: "/nonexistent/galopin-e2e-command" }
										: {
												command: process.execPath,
												args: [SERVER],
												env: { PROBE_MODE: c.kind === "exit" ? "exit" : "error" },
											},
							},
						}),
			});
			await expect
				.poll(async () => db.collection("codeDevices").findOne({ name: machine?.name }), {
					timeout: 30_000,
				})
				.not.toBeNull();
			const device = await db.collection("codeDevices").findOne({ name: machine?.name });
			const deviceId = String(device?._id);
			const confirm = await page.request.patch(
				`${E2E_APP_URL}/api/v2/code/devices?id=${deviceId}`,
				{
					headers: { origin: E2E_APP_URL, "content-type": "application/json" },
					data: { action: "confirm" },
				}
			);
			expect(confirm.ok(), await confirm.text()).toBe(true);
			// The built-in connector is on by default; a server of mcp.json is off until switched on.
			if (!files) {
				await db
					.collection("connectorSwitches")
					.insertOne({ userId, on: [`local:${deviceId}:demo`], off: [] } as never);
			}
			const res = await page.request.post(`${E2E_APP_URL}/conversation`, {
				headers: { origin: E2E_APP_URL, "content-type": "application/json" },
				data: { model: "test-org/test-model" },
			});
			const conversationId = ((await res.json()) as { conversationId: string }).conversationId;
			await page.goto(`${E2E_APP_URL}/conversation/${conversationId}`);
			await mockOpenAI.setScenario(conversationId, {
				toolCalls: [
					{
						id: "call_load",
						name: "load_tools",
						arguments: JSON.stringify({ connectors: [name] }),
					},
				],
				content: ["Done."],
				finishReason: "stop",
			});
			await page.getByPlaceholder("Ask anything").fill(`load ${name}`);
			await page.getByRole("button", { name: "Send message" }).click();
			let answer = "";
			await expect
				.poll(
					async () => {
						const conv = await db
							.collection("conversations")
							.findOne({ _id: new ObjectId(conversationId) });
						const text = JSON.stringify(conv?.messages ?? []);
						answer =
							[...text.matchAll(/"outputs":\[\{"text":"([^"]*)"/g)].map((m) => m[1]).at(-1) ?? "";
						return answer;
					},
					{ timeout: 60_000 }
				)
				.not.toBe("");
			expect(answer).toMatch(c.expectReason);
			if (c.expectLog) {
				await expect.poll(() => machine?.logs() ?? "", { timeout: 10_000 }).toMatch(c.expectLog);
			}
			// Whatever it said, the chat's words carry no path or command of the machine's.
			expect(answer).not.toContain("/nonexistent");
		});
	}
});
