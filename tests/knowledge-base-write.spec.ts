/**
 * The assistant adds an artifact to a knowledge base attached to the chat, end to end (ADR 0137
 * amendment): a mock model makes a Markdown artifact in one turn and keeps it in the attached base
 * in the next. The transcript shows a card naming the base and the source, with Remove; the base's
 * own page lists the file; a base the user can only read is refused and nothing is written there.
 *
 * This deployment has no search model and no Postgres, so the file is read but not indexed (it
 * stays listed as failed, for its owner to retry). That a base's file is found by search, replaced
 * and removed is covered against a real pipeline's stand-ins by `knowledgeBaseWrite.spec.ts`, and
 * the card's Remove by `MemoryCard.svelte.test.ts`.
 */
import { test, expect, E2E_APP_BASE, waitForHydration } from "./fixtures.ts";
import { ObjectId, type Db } from "mongodb";
import type { Page } from "playwright/test";

const MODEL = "test-org/artifact-tool";

async function installUserSession(db: Db, sessionId: string): Promise<ObjectId> {
	const now = new Date();
	const { insertedId } = await db.collection("users").insertOne({
		name: "E2E Owner",
		username: "e2e-owner",
		hfUserId: "e2e-owner-sub",
		email: "owner@example.org",
		avatarUrl: undefined,
		createdAt: now,
		updatedAt: now,
	});
	await db.collection("sessions").insertOne({
		sessionId,
		userId: insertedId,
		expiresAt: new Date(now.getTime() + 24 * 3600 * 1000),
		createdAt: now,
		updatedAt: now,
		authTime: now,
		oauth: {
			token: { value: "e2e-owner-token", expiresAt: new Date(now.getTime() + 3600 * 1000) },
		},
	});
	await db
		.collection("settings")
		.updateOne({ sessionId }, { $set: { userId: insertedId, activeModel: MODEL } });
	return insertedId;
}

async function makeBase(db: Db, ownerId: ObjectId, name: string, sharedTo?: string) {
	const _id = new ObjectId();
	const now = new Date();
	await db.collection("vectorStores").insertOne({
		_id,
		name,
		ownerId,
		embeddingModel: "e2e-embed",
		dimensions: null,
		chunkChars: 1000,
		chunkOverlap: 100,
		shares: sharedTo ? [{ kind: "user", principal: sharedTo, role: "viewer" }] : [],
		createdAt: now,
		updatedAt: now,
	});
	return _id;
}

async function send(page: Page, text: string) {
	await page.getByPlaceholder("Ask anything").fill(text);
	await page.getByRole("button", { name: "Send message" }).click();
}

test("an artifact is added to an attached knowledge base, shown as a card, and listed on the base's page", async ({
	page,
	db,
	session,
	mockOpenAI,
}) => {
	test.setTimeout(180_000);
	const userId = await installUserSession(db, session.sessionId);
	const mine = await makeBase(db, userId, "Field notes");
	const theirs = await makeBase(db, new ObjectId(), "Their library", "owner@example.org");

	// Turn 1: the model writes a Markdown artifact.
	await mockOpenAI.setDefaultScenario({
		toolCalls: [
			{
				id: "call_artifact",
				name: "artifact",
				arguments: JSON.stringify({
					command: "create",
					identifier: "heron-report",
					type: "markdown",
					title: "Heron report",
					content: "# Heron report\n\nForty herons were counted in the delta.\n",
				}),
			},
		],
		content: ["Here", " is", " the", " report", "."],
		chunkDelayMs: 10,
		finishReason: "stop",
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await send(page, "write a short heron report");
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await waitForHydration(page);
	const conversationId = new ObjectId(page.url().split("/").pop() ?? "");
	await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
		"Here is the report.",
		{ timeout: 90_000 }
	);
	// The user attaches the two bases to this chat (the composer's own state is this field).
	await db
		.collection("conversations")
		.updateOne(
			{ _id: conversationId },
			{ $set: { knowledgeBaseIds: [mine.toString(), theirs.toString()] } }
		);

	// Turn 2: the model keeps the artifact in the attached base, then tries the read-only one.
	await mockOpenAI.setDefaultScenario({
		toolCalls: [
			{
				id: "call_add",
				name: "add_knowledge_file",
				arguments: JSON.stringify({ knowledge_base: "Field notes", from_artifact: "heron-report" }),
			},
		],
		content: ["Kept", " it", " in", " Field", " notes", "."],
		chunkDelayMs: 10,
		finishReason: "stop",
	});
	await page.goto(`${E2E_APP_BASE}/conversation/${conversationId}`);
	await waitForHydration(page);
	await send(page, "keep that report in Field notes");
	const assistant = page.locator('[data-message-role="assistant"]').last();
	await expect(assistant).toContainText("Kept it in Field notes.", { timeout: 90_000 });
	await expect(assistant.getByText("Added to Field notes")).toBeVisible({ timeout: 30_000 });
	await expect(assistant).toContainText("Heron report.md");
	await expect(assistant.getByRole("button", { name: "Remove" })).toBeVisible();
	await page.screenshot({ path: test.info().outputPath("chat-card.png"), fullPage: false });

	// The file is a document of the owner's base, the assistant's, with the artifact's text.
	const rows = await db.collection("knowledgeDocuments").find({ storeId: mine }).toArray();
	expect(rows.map((row) => row.title)).toEqual(["Heron report.md"]);
	expect(rows[0].assistantAdded.userId.toString()).toBe(userId.toString());
	expect(rows[0].assistantAdded.conversationId.toString()).toBe(conversationId.toString());
	expect(rows[0].text).toContain("Forty herons were counted in the delta.");
	// The base's own page lists it.
	await page.goto(`${E2E_APP_BASE}/knowledge/${mine}`);
	await expect(page.getByText("Heron report.md")).toBeVisible({ timeout: 30_000 });
	await page.screenshot({ path: test.info().outputPath("knowledge-page.png"), fullPage: false });

	// Turn 3: the base the user can only read is refused, and nothing is written there.
	await mockOpenAI.setDefaultScenario({
		toolCalls: [
			{
				id: "call_readonly",
				name: "add_knowledge_file",
				arguments: JSON.stringify({
					knowledge_base: "Their library",
					from_artifact: "heron-report",
				}),
			},
		],
		content: ["That", " base", " is", " read-only", "."],
		chunkDelayMs: 10,
		finishReason: "stop",
	});
	await page.goto(`${E2E_APP_BASE}/conversation/${conversationId}`);
	await waitForHydration(page);
	await send(page, "and in Their library");
	await expect(page.getByText("That base is read-only.")).toBeVisible({ timeout: 90_000 });
	await expect
		.poll(
			async () =>
				JSON.stringify(
					(await mockOpenAI.requests()).filter((r) => r.path === "/v1/chat/completions")
				).includes("only its owner can add to it"),
			{ timeout: 30_000 }
		)
		.toBe(true);
	expect(await db.collection("knowledgeDocuments").countDocuments({ storeId: theirs })).toBe(0);
});
