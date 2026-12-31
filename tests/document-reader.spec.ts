/**
 * A user with a document reader of their own provider may choose it: for their chat uploads in
 * their settings, and per knowledge base in the base's settings. Everyone else gets the default
 * and no choice.
 *
 * The base is a row seeded in Mongo — what is under test is the choice and its
 * saving, not indexing. The user is a real row with a session, as
 * `project-page.spec` does.
 */
import { test, expect, E2E_APP_BASE } from "./fixtures.ts";
import { ObjectId, type Db } from "mongodb";
import { MOCK_BYOK_TOKEN } from "./mock-openai.ts";

async function installUserSession(
	db: Db,
	sessionId: string,
	token = "e2e-reader-token"
): Promise<ObjectId> {
	const now = new Date();
	const { insertedId } = await db.collection("users").insertOne({
		name: "E2E Reader",
		username: "e2e-reader",
		hfUserId: "e2e-reader-sub",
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
			token: { value: token, expiresAt: new Date(now.getTime() + 3600 * 1000) },
		},
	});
	await db.collection("settings").updateOne({ sessionId }, { $set: { userId: insertedId } });
	return insertedId;
}

test("choose a default reader for chat uploads and a reader for one knowledge base", async ({
	page,
	db,
	session,
}) => {
	const userId = await installUserSession(db, session.sessionId, MOCK_BYOK_TOKEN);

	// The user's default, starting as the deployment's.
	await page.goto(`${E2E_APP_BASE}/settings/chats`);
	const mine = page.getByLabel("Read documents with");
	await expect(mine).toBeVisible();
	await expect(mine.getByRole("option", { name: "my/e2e-ocr" })).toBeAttached();
	// Never the deployment's other readers.
	await expect(mine.getByRole("option", { name: "mistral-ocr-4.1" })).toHaveCount(0);
	await expect(mine).toHaveValue("");
	const saved = page.waitForResponse(
		(r) => r.url().includes("/api/v2/user/document-reader") && r.request().method() === "PUT"
	);
	await mine.selectOption("my/e2e-ocr");
	expect((await saved).ok()).toBe(true);
	await expect
		.poll(async () => (await db.collection("settings").findOne({ userId }))?.documentReader)
		.toBe("my/e2e-ocr");
	await page.reload();
	await expect(page.getByLabel("Read documents with")).toHaveValue("my/e2e-ocr");

	// One base's own, saved as it is chosen and applying to new uploads only.
	const now = new Date();
	const { insertedId: baseId } = await db.collection("vectorStores").insertOne({
		name: "Handbook",
		ownerId: userId,
		embeddingModel: "test-embedding",
		dimensions: null,
		chunkChars: 1200,
		chunkOverlap: 150,
		shares: [],
		createdAt: now,
		updatedAt: now,
	});
	await page.goto(`${E2E_APP_BASE}/knowledge/${baseId}`);
	// The reader choice sits in the closed "Advanced" section of a knowledge base.
	await page.getByTestId("kb-advanced").getByText("Advanced").click();
	const base = page.getByLabel("Read documents with");
	await expect(base).toHaveValue("");
	await expect(page.getByText("Applies to files you add from now on")).toBeVisible();
	await base.selectOption("my/e2e-ocr");
	await expect(page.getByText("New uploads to this knowledge base use this reader")).toBeVisible();
	await expect
		.poll(async () => (await db.collection("vectorStores").findOne({ _id: baseId }))?.readerModel)
		.toBe("my/e2e-ocr");

	await db.collection("vectorStores").deleteMany({ _id: baseId });
});

test("a user with no reader of their own has no choice to make", async ({ page, db, session }) => {
	await installUserSession(db, session.sessionId);
	await page.goto(`${E2E_APP_BASE}/settings/chats`);
	await expect(page.getByTestId("delete-all-chats")).toBeVisible();
	await expect(page.getByTestId("document-reader-setting")).toHaveCount(0);
});
