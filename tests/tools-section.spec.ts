/**
 * Tools, through the real app against the mock gateway: one sidebar entry, four sections (Schedules,
 * Document extraction, Transcription, Speech), each its own address; walked through as Resources is: a list on a phone, a menu on the left on a wide screen.
 * A recording and a document go through the standalone tools to the mock's `/v1/audio/transcriptions`
 * and `/v1/ocr` as the signed-in user, text goes to `/v1/audio/speech` and back as audio, and the old `/schedules` addresses redirect with their query.
 *
 * Signed in with a seeded session that carries a gateway token, as `composer-audio.spec` does: a
 * session-only visitor has no credential to call the gateway with.
 */
import type { Db } from "mongodb";
import type { Page } from "playwright/test";
import { test, expect, E2E_APP_BASE } from "./fixtures.ts";
import { MOCK_TRANSCRIPT } from "./mock-openai.ts";

async function signIn(db: Db, sessionId: string): Promise<void> {
	await db.collection("knowledgeConfig").deleteMany({});
	const now = new Date();
	const { insertedId } = await db.collection("users").insertOne({
		name: "E2E Tooler",
		username: "e2e-tooler",
		hfUserId: "e2e-tooler-sub",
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
			token: { value: "e2e-tooler-token", expiresAt: new Date(now.getTime() + 3600 * 1000) },
		},
	});
	await db.collection("settings").updateOne({ sessionId }, { $set: { userId: insertedId } });
}

/** A real, tiny mono WAV (half a second of silence). */
function wav(): Buffer {
	const data = Buffer.alloc(8000);
	const header = Buffer.alloc(44);
	header.write("RIFF", 0);
	header.writeUInt32LE(36 + data.length, 4);
	header.write("WAVEfmt ", 8);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(8000, 24);
	header.writeUInt32LE(16000, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36);
	header.writeUInt32LE(data.length, 40);
	return Buffer.concat([header, data]);
}

/** Tools has no composer to type into (what `waitForHydration` does). Not "networkidle": the
 * event stream stays open. */
const hydrated = (page: Page) =>
	page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");

async function horizontalOverflow(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		[document.documentElement, ...document.querySelectorAll<HTMLElement>("body *")]
			.filter((el) => {
				const style = getComputedStyle(el);
				const scrolls = el === document.documentElement || /auto|scroll/.test(style.overflowX);
				return scrolls && el.scrollWidth > el.clientWidth + 1;
			})
			.map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)}`)
	);
}

test("@smoke Tools on a phone: the list, Schedules, Transcription and Document extraction", async ({
	page,
	db,
	session,
	mockOpenAI,
}) => {
	await signIn(db, session.sessionId);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto(`${E2E_APP_BASE}/tools`);
	await hydrated(page);

	// A bare /tools is the list, with the way back to the chat.
	const list = page.getByRole("heading", { name: "Tools", level: 1 });
	const up = page.getByTestId("settings-up");
	await expect(list).toBeVisible();
	await expect(page.getByRole("link", { name: "Back to chat" })).toBeVisible();
	expect(await horizontalOverflow(page)).toEqual([]);

	// An item of Schedules is one level more: the arrow and Back go up one at a time.
	await page.getByRole("link", { name: "Schedules" }).click();
	await expect(page).toHaveURL(/\/tools\/schedules$/);
	const schedules = page.getByRole("heading", { name: "Schedules", level: 1 });
	const editor = page.getByRole("heading", { name: "New schedule", level: 1 });
	await expect(schedules).toBeVisible();
	await page.getByTestId("new-schedule").click();
	await expect(editor).toBeVisible();
	expect(await horizontalOverflow(page)).toEqual([]);
	await up.click();
	await expect(schedules).toBeVisible();
	await page.goForward();
	await expect(editor).toBeVisible();
	await page.goBack();
	await expect(schedules).toBeVisible();
	// Typed text is not dropped without asking.
	await page.getByTestId("new-schedule").click();
	await page.getByLabel("Name", { exact: true }).fill("Morning news");
	await up.click();
	await expect(page.getByRole("heading", { name: "Leave without saving?" })).toBeVisible();
	await page.getByRole("button", { name: "Discard" }).click();
	await expect(schedules).toBeVisible();
	await up.click();
	await expect(list).toBeVisible();
	// Going up went back, it did not add to the history: Schedules is still the next entry.
	await page.goForward();
	await expect(schedules).toBeVisible();
	await up.click();
	await expect(list).toBeVisible();

	await page.getByRole("link", { name: "Transcription" }).click();
	await expect(page).toHaveURL(/\/tools\/transcription$/);
	await expect(page.getByText(/Up to 25 MB per file/)).toBeVisible();
	await expect(page.getByTestId("transcription-kept")).toContainText("Kept until you delete it");
	await expect(page.getByTestId("transcription-recent-empty")).toBeVisible();

	await page.getByTestId("transcription-input").setInputFiles({
		name: "standup.wav",
		mimeType: "audio/wav",
		buffer: wav(),
	});
	await expect(page.getByTestId("transcription-file")).toContainText("standup.wav");
	await page.getByTestId("transcription-submit").click();
	await expect(page.getByTestId("transcription-text")).toHaveText(MOCK_TRANSCRIPT);
	await expect(page.getByTestId("transcription-copy")).toBeVisible();
	await expect(page.getByTestId("transcription-download.txt")).toBeVisible();
	expect(await horizontalOverflow(page)).toEqual([]);

	// One call to the gateway, as the user, by the catalogue's model.
	const calls = (await mockOpenAI.requests()).filter((r) => r.path === "/v1/audio/transcriptions");
	expect(calls).toHaveLength(1);
	expect(calls[0].body).toMatchObject({
		model: "mock-whisper",
		authorization: "Bearer e2e-tooler-token",
	});

	// The run is an entry of the user's history, and the page now works on its stored file.
	await expect(page.getByTestId("transcription-recent-item")).toHaveCount(1);
	await expect(page.getByTestId("transcription-recent-item")).toContainText("standup.wav");
	await expect(page.getByTestId("transcription-submit")).toContainText("Run again");
	expect(await horizontalOverflow(page)).toEqual([]);

	// The same options again are answered from the entry's stored result: no second call, no upload.
	await page.getByTestId("transcription-submit").click();
	await expect(page.getByTestId("transcription-cached")).toBeVisible();
	expect(
		(await mockOpenAI.requests()).filter((r) => r.path === "/v1/audio/transcriptions")
	).toHaveLength(1);

	// It survives a reload (kept until deleted), opens again, and deleting it empties the list.
	await page.reload();
	await hydrated(page);
	await expect(page.getByTestId("transcription-recent-item")).toHaveCount(1);
	await page.getByTestId("transcription-recent-open").click();
	await expect(page.getByTestId("transcription-text")).toHaveText(MOCK_TRANSCRIPT);
	await page.getByTestId("transcription-recent-delete").click();
	await page.getByTestId("transcription-recent-confirm-delete").click();
	await expect(page.getByTestId("transcription-recent-empty")).toBeVisible();
	await expect(page.getByTestId("transcription-result")).toHaveCount(0);

	// Document extraction: up to the list, then a PDF through the mock reader.
	await up.click();
	await page.getByRole("link", { name: "Document extraction" }).click();
	await expect(page).toHaveURL(/\/tools\/extraction$/);
	await expect(page.getByText(/Up to 30 MB per file/)).toBeVisible();
	await page.getByTestId("extraction-input").setInputFiles({
		name: "report.pdf",
		mimeType: "application/pdf",
		buffer: Buffer.from("%PDF-1.4\n% a pretend report\n"),
	});
	await expect(page.getByLabel("Pages")).toBeVisible();
	await page.getByTestId("extraction-submit").click();
	await expect(page.getByTestId("extraction-text")).toContainText(
		"Page one of the mock PDF has real text on it"
	);
	await expect(page.getByTestId("extraction-download.md")).toBeVisible();
	expect(await horizontalOverflow(page)).toEqual([]);

	// A document the reader cannot take is refused with the reason, not a blank screen.
	await page.getByTestId("extraction-input").setInputFiles({
		name: "notes.txt",
		mimeType: "text/plain",
		buffer: Buffer.from("just some text"),
	});
	await page.getByTestId("extraction-submit").click();
	await expect(page.getByTestId("extraction-error")).toContainText(
		"is not a document the reader takes"
	);
});

test("the sidebar has one Tools row and the old /schedules addresses redirect with their query", async ({
	page,
	db,
	session,
}) => {
	await signIn(db, session.sessionId);
	await page.goto(`${E2E_APP_BASE}/`);
	await hydrated(page);
	const nav = page.getByRole("navigation").first();
	await expect(nav.getByTestId("tools-link")).toContainText("Tools");
	await expect(nav.getByText("Schedules", { exact: true })).toHaveCount(0);

	await nav.getByTestId("tools-link").click();
	await expect(page).toHaveURL(/\/tools\/schedules/);

	await page.goto(`${E2E_APP_BASE}/schedules?kind=agent`);
	await expect(page).toHaveURL(/\/tools\/schedules\?kind=agent$/);
	const res = await page.request.get(`${E2E_APP_BASE}/schedules?new=1`, { maxRedirects: 0 });
	expect(res.status()).toBe(308);
	expect(res.headers()["location"]).toMatch(/\/tools\/schedules\?new=1$/);
});

test("desktop: /tools opens the first section beside the menu, each section its own address", async ({
	page,
	db,
	session,
}) => {
	await signIn(db, session.sessionId);
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(`${E2E_APP_BASE}/tools`);
	await hydrated(page);
	await expect(page).toHaveURL(/\/tools\/schedules$/);
	const menu = page.getByTestId("settings-menu");
	await menu.getByRole("link", { name: "Transcription" }).click();
	await expect(page).toHaveURL(/\/tools\/transcription$/);
	await expect(menu.getByRole("link", { name: "Transcription" })).toHaveAttribute(
		"aria-current",
		"page"
	);
	await menu.getByRole("link", { name: "Schedules" }).click();
	await expect(page).toHaveURL(/\/tools\/schedules$/);
	await expect(menu.getByRole("link", { name: "Schedules" })).toHaveAttribute(
		"aria-current",
		"page"
	);
});

test("Speech: a voice from the model's list, then play and download the audio", async ({
	page,
	db,
	session,
	mockOpenAI,
}) => {
	await signIn(db, session.sessionId);
	await page.goto(`${E2E_APP_BASE}/tools/speech`);
	await hydrated(page);

	// The model's own default is preselected.
	await expect(page.getByLabel("Voice", { exact: true })).toHaveValue("bass");
	await page.getByLabel("Text to speak").fill("Good morning.");
	await page.getByTestId("speech-submit").click();

	const player = page.getByLabel("Audio of your text");
	await expect(player).toBeVisible();
	// The player really decodes it: half a second of audio.
	await expect.poll(() => player.evaluate((el: HTMLAudioElement) => el.duration)).toBeCloseTo(0.5);
	const download = page.waitForEvent("download");
	await page.getByTestId("speech-download").click();
	expect((await download).suggestedFilename()).toBe("speech.wav");

	const calls = (await mockOpenAI.requests()).filter((r) => r.path === "/v1/audio/speech");
	expect(calls).toHaveLength(1);
	expect(calls[0].body).toMatchObject({
		model: "mock-speech",
		voice: "bass",
		input: "Good morning.",
		authorization: "Bearer e2e-tooler-token",
	});
});
