/**
 * A connector's read-only tool runs without an approval card in Ask mode (ADR 0147, part 1); a tool
 * that declares nothing still asks. The mock MCP server declares `readOnlyHint` on `echo` and
 * nothing on `add`.
 */
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { test, expect, E2E_APP_BASE, MOCK_MCP_URL, waitForHydration } from "./fixtures";
import { seedUser } from "./machineHarness";

test("Ask mode: the read-only tool runs without a card, the other one asks", async ({
	page,
	db,
	session,
	mockOpenAI,
	mockMcp,
}) => {
	test.setTimeout(180_000);
	const userId = await seedUser(db, session.sessionId, `e2e-${randomUUID()}`);
	await db.collection("settings").updateOne({ userId }, { $set: { toolApprovalPolicy: "manual" } });
	const id = new ObjectId();
	await db.collection("mcpConnectors").insertOne({
		_id: id,
		userId: new ObjectId(),
		scope: "deployment",
		name: "Mock",
		url: MOCK_MCP_URL,
		auth: "none",
		probedAt: new Date(),
		tools: [
			{ name: "echo", description: "Echoes back the text it is given." },
			{ name: "add", description: "Adds two numbers and returns the sum." },
		],
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await db.collection("connectorModes").insertOne({
		_id: new ObjectId(),
		key: `connector:${id}`,
		mode: "on",
		alwaysLoaded: true,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await mockMcp.reset();
	await mockOpenAI.setDefaultScenario({
		toolCalls: [
			{ id: "call_echo", name: "echo", arguments: JSON.stringify({ text: "READONLY-OK" }) },
		],
		content: ["Echo done."],
		chunkDelayMs: 10,
		finishReason: "stop",
	});

	await page.goto(`${E2E_APP_BASE}/`);
	await waitForHydration(page);
	await page.getByPlaceholder("Ask anything").fill("echo");
	await page.getByRole("button", { name: "Send message" }).click();
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	const last = page.locator('[data-message-role="assistant"]').last();
	await expect(last).toContainText("Echo done.", { timeout: 120_000 });
	await expect(last.getByRole("button", { name: "Allow once" })).toHaveCount(0);
	expect((await mockMcp.calls()).filter((c) => c.name === "echo")).toHaveLength(1);

	// The same connector's tool without the hint still asks.
	await mockOpenAI.setDefaultScenario({
		toolCalls: [{ id: "call_add", name: "add", arguments: JSON.stringify({ a: 2, b: 3 }) }],
		content: ["Add done."],
		chunkDelayMs: 10,
		finishReason: "stop",
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await waitForHydration(page);
	await page.getByPlaceholder("Ask anything").fill("add");
	await page.getByRole("button", { name: "Send message" }).click();
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(
		page
			.locator('[data-message-role="assistant"]')
			.last()
			.getByRole("button", { name: "Allow once" })
	).toBeVisible({ timeout: 60_000 });
	expect((await mockMcp.calls()).filter((c) => c.name === "add")).toHaveLength(0);
});
