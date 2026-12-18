/**
 * Audio in the composer, end to end, against the mock gateway: an attached audio
 * file is transcribed once at upload (the mock's `/v1/audio/transcriptions`, with
 * the user's token) and the model's request carries the transcript; the chip
 * opens a panel with the player and the transcript; and dictation with the
 * transcription model records, sends the recording through the gateway route and
 * puts the text in the message box.
 *
 * Signed in with a seeded session, as `scanned-pdf.spec` does: a session-only
 * visitor has no gateway credential to transcribe with.
 */
import {
	test,
	expect,
	E2E_APP_BASE,
	MOCK_OPENAI_ORIGIN,
	waitForHydration,
	type MockOpenAIControl,
} from "./fixtures.ts";
import { MOCK_LIVE_PIECES, MOCK_TRANSCRIPT } from "./mock-openai.ts";
import type { Db } from "mongodb";
import type { APIRequestContext } from "playwright/test";

async function signIn(db: Db, sessionId: string, token = "e2e-listener-token"): Promise<void> {
	// No stored transcription choice: the first model of the catalogue decides.
	await db.collection("knowledgeConfig").deleteMany({});
	const now = new Date();
	const { insertedId } = await db.collection("users").insertOne({
		name: "E2E Listener",
		username: "e2e-listener",
		hfUserId: "e2e-listener-sub",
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
	await db
		.collection("settings")
		.updateOne({ sessionId }, { $set: { userId: insertedId, activeModel: "test-org/test-model" } });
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

/** The first Ogg page of an Opus stream, as a recorder writes it. */
function oggOpus(): Buffer {
	return Buffer.concat([
		Buffer.from("OggS"),
		Buffer.from([0, 2]),
		Buffer.alloc(20),
		Buffer.from([1, 19]),
		Buffer.from("OpusHead"),
		Buffer.from([1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0]),
		Buffer.alloc(200),
	]);
}

/** An audio-only MP4 of this brand: `ftyp`, then one sound track's `hdlr`. */
function mp4Audio(brand: string): Buffer {
	const box = (type: string, payload: Buffer) => {
		const head = Buffer.alloc(8);
		head.writeUInt32BE(8 + payload.length, 0);
		head.write(type, 4, "latin1");
		return Buffer.concat([head, payload]);
	};
	return Buffer.concat([
		box("ftyp", Buffer.concat([Buffer.from(brand, "latin1"), Buffer.alloc(4)])),
		box("hdlr", Buffer.concat([Buffer.alloc(8), Buffer.from("soun"), Buffer.alloc(12)])),
		Buffer.alloc(400),
	]);
}

type Recorded = Awaited<ReturnType<MockOpenAIControl["requests"]>>[number];
const transcriptions = (requests: Recorded[]) =>
	requests.filter((r) => r.path === "/v1/audio/transcriptions");

test("an attached audio file is transcribed once and the model reads the transcript", async ({
	page,
	db,
	session,
	mockOpenAI,
}) => {
	await signIn(db, session.sessionId);
	await mockOpenAI.setDefaultScenario("plainText");
	await page.goto(`${E2E_APP_BASE}/`);
	await waitForHydration(page);

	await page.getByLabel("Upload file").setInputFiles({
		name: "standup.wav",
		mimeType: "audio/wav",
		buffer: wav(),
	});
	// The composer's chip: the name with an audio badge.
	await expect(page.getByText("standup.wav")).toBeVisible();
	await expect(page.getByTestId("audio-badge")).toBeVisible();

	await page.getByPlaceholder("Ask anything").fill("what was said?");
	await page.getByRole("button", { name: "Send message" }).click();
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
		"Hello from the mock server."
	);

	const requests = await mockOpenAI.requests();
	// One transcription, as the signed-in user, by the catalogue's first model.
	expect(transcriptions(requests)).toHaveLength(1);
	expect(transcriptions(requests)[0].body).toMatchObject({
		model: "mock-whisper",
		authorization: "Bearer e2e-listener-token",
	});
	// The model's request carries the transcript, labelled with the file.
	const chat = requests.filter((r) => r.path === "/v1/chat/completions").at(-1);
	const sent = JSON.stringify(chat?.body);
	expect(sent).toContain(MOCK_TRANSCRIPT);
	expect(sent).toContain("standup.wav");

	// The chip in the conversation carries the duration the gateway reported,
	// and opens the player with the transcript.
	await expect(page.getByTestId("audio-duration")).toHaveText("0:07");
	await page.getByTestId("audio-chip").click();
	await expect(page.getByTestId("audio-transcript")).toHaveText(MOCK_TRANSCRIPT);
	await expect(page.locator("audio[controls]")).toHaveAttribute("src", /\/output\/[a-f0-9]{64}$/);

	// The player can seek: the stored file answers a Range with a 206.
	const src = (await page.locator("audio[controls]").getAttribute("src")) ?? "";
	const ranged = await page.request.get(src, { headers: { range: "bytes=0-9" } });
	expect(ranged.status()).toBe(206);
	expect(ranged.headers()["content-range"]).toMatch(/^bytes 0-9\/\d+$/);
	expect(ranged.headers()["accept-ranges"]).toBe("bytes");
	expect((await ranged.body()).length).toBe(10);

	// A second question is not another transcription.
	await page.getByRole("button", { name: "Close" }).click();
	await expect(page.getByTestId("audio-panel")).toBeHidden();
	await page.getByPlaceholder("Ask anything").fill("and then?");
	await page.getByRole("button", { name: "Send message" }).click();
	await expect(page.locator('[data-message-role="assistant"]')).toHaveCount(2);
	expect(transcriptions(await mockOpenAI.requests())).toHaveLength(1);
});

// Phones report these files with types the picker did not list, or none at all.
for (const [name, mimeType, buffer, sent] of [
	["voice note.opus", "", oggOpus(), { filename: "voice note.ogg", fileType: "audio/ogg" }],
	["opus.opus", "audio/x-opus+ogg", oggOpus(), { filename: "opus.ogg", fileType: "audio/ogg" }],
	[
		"recording.m4a",
		"audio/mp4a-latm",
		mp4Audio("M4A "),
		{ filename: "recording.m4a", fileType: "audio/mp4" },
	],
	["call.m4a", "", mp4Audio("3gp4"), { filename: "call.m4a", fileType: "audio/mp4" }],
] as const) {
	test(`an attached ${name} (declared "${mimeType}") is accepted and transcribed`, async ({
		page,
		db,
		session,
		mockOpenAI,
	}) => {
		await signIn(db, session.sessionId);
		await mockOpenAI.setDefaultScenario("plainText");
		await page.goto(`${E2E_APP_BASE}/`);
		await waitForHydration(page);

		await page.getByLabel("Upload file").setInputFiles({ name, mimeType, buffer });
		await expect(page.getByText(name)).toBeVisible();
		await expect(page.getByTestId("audio-badge")).toBeVisible();

		await page.getByPlaceholder("Ask anything").fill("what was said?");
		await page.getByRole("button", { name: "Send message" }).click();
		await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
		await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
			"Hello from the mock server."
		);

		const heard = transcriptions(await mockOpenAI.requests());
		expect(heard).toHaveLength(1);
		expect(heard[0].body).toMatchObject(sent);
		// The chip in the conversation has its facts (the transcript's duration) once
		// the message is stored; only then does a click open the panel.
		await expect(page.getByTestId("audio-duration")).toHaveText("0:07");
		await page.getByTestId("audio-chip").click();
		await expect(page.getByTestId("audio-transcript")).toHaveText(MOCK_TRANSCRIPT);
	});
}

test("dictation by the transcription model puts the transcript in the message box", async ({
	page,
	db,
	session,
	mockOpenAI,
}) => {
	await signIn(db, session.sessionId);
	// A real, silent MediaStream, so the real MediaRecorder has something to record
	// without a microphone.
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "mediaDevices", {
			configurable: true,
			value: {
				getUserMedia: async () => {
					// A quiet tone: a context with nothing playing into it records no chunks.
					const context = new AudioContext();
					await context.resume();
					const tone = context.createOscillator();
					const gain = context.createGain();
					gain.gain.value = 0.001;
					const destination = context.createMediaStreamDestination();
					tone.connect(gain).connect(destination);
					tone.start();
					return destination.stream;
				},
			},
		});
	});
	await page.goto(`${E2E_APP_BASE}/`);
	await waitForHydration(page);

	await page.getByRole("button", { name: "Start voice recording" }).click();
	// The timer counts while recording.
	await expect(page.getByTestId("recording-timer")).toBeVisible();
	await expect(page.getByTestId("recording-timer")).not.toHaveText("0:00");
	await page.getByRole("button", { name: "Stop and transcribe" }).click();

	// The text goes into the box first; nothing is sent.
	await expect(page.getByPlaceholder("Ask anything")).toHaveValue(MOCK_TRANSCRIPT);
	await expect(page).toHaveURL(`${E2E_APP_BASE}/`);
	const heard = transcriptions(await mockOpenAI.requests());
	expect(heard).toHaveLength(1);
	expect(heard[0].body).toMatchObject({ authorization: "Bearer e2e-listener-token" });

	// The person sends it themselves: the message is marked, and the model is told.
	await mockOpenAI.setDefaultScenario("plainText");
	await page.getByRole("button", { name: "Send message" }).click();
	await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
	await expect(page.locator('[data-message-role="assistant"]').last()).toContainText(
		"Hello from the mock server."
	);
	await expect(page.getByTestId("dictated-mark")).toBeVisible();
	const chat = (await mockOpenAI.requests())
		.filter((r) => r.path === "/v1/chat/completions")
		.at(-1);
	expect(JSON.stringify(chat?.body)).toContain("dictated by voice");
});

// -- live dictation (ADR 0146) -----------------------------------------------------------------

/** A silent microphone: the real AudioContext and worklet capture it, so the real pcm16 path runs. */
const silentMicrophone = () => {
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: {
			getUserMedia: async () => {
				const context = new AudioContext();
				await context.resume();
				const tone = context.createOscillator();
				const gain = context.createGain();
				gain.gain.value = 0.001;
				const destination = context.createMediaStreamDestination();
				tone.connect(gain).connect(destination);
				tone.start();
				return destination.stream;
			},
		},
	});
};

async function liveModel(request: APIRequestContext, enabled: boolean) {
	await request.post(`${MOCK_OPENAI_ORIGIN}/__control/live-transcription`, { data: { enabled } });
}

const realtimeSessions = (requests: Recorded[]) =>
	requests.filter((r) => r.path === "/v1/realtime");

test.describe("live dictation", () => {
	// A token of their own: the server remembers a user's catalogue for a short while, and the
	// other specs here sign in with the shared one while the model has no live mode.
	test.afterEach(async ({ request }) => liveModel(request, false));

	test("streams into the message box as the user speaks, and nothing is sent by itself", async ({
		page,
		db,
		session,
		mockOpenAI,
		request,
	}) => {
		await signIn(db, session.sessionId, "e2e-live-listener-token");
		await liveModel(request, true);
		await page.addInitScript(silentMicrophone);
		await page.goto(`${E2E_APP_BASE}/`);
		await waitForHydration(page);

		await page.getByRole("button", { name: "Start voice recording" }).click();
		// The strip says it is live, and the composer stays: the words grow in it.
		await expect(page.getByRole("button", { name: "Stop dictating" })).toBeVisible();
		const box = page.getByPlaceholder("Ask anything");
		await expect(box).toBeVisible();
		await expect(box).toHaveValue(new RegExp(MOCK_LIVE_PIECES[0].trim()), { timeout: 15_000 });
		await expect(box).toHaveValue(/is on Tuesday/, { timeout: 15_000 });
		// Typed meanwhile: kept.
		// At the live end of the box, not a read-then-fill: the next streamed words can land between
		// the read and the fill, and the fill would then put the stale text back over them.
		await box.press("End");
		await box.pressSequentially(" (typed)");
		await expect(page.getByTestId("live-dictation-text")).toBeAttached();

		await page.getByRole("button", { name: "Stop dictating" }).click();
		await expect(page.getByTestId("recording-timer")).toBeHidden();
		await expect(box).toHaveValue(/\(typed\)/);
		await expect(box).toHaveValue(/said the mock voice\./);
		await expect(page).toHaveURL(`${E2E_APP_BASE}/`);

		// The gateway's realtime socket was dialled as the signed-in user, and no file was posted.
		const requests = await mockOpenAI.requests();
		const sessions = realtimeSessions(requests);
		expect(sessions).toHaveLength(1);
		expect(sessions[0].body.authorization).toBe("Bearer e2e-live-listener-token");
		expect(sessions[0].body.model).toBe("mock-whisper");
		expect(sessions[0].body.events).toContain("input_audio_buffer.commit");
		expect(transcriptions(requests)).toHaveLength(0);

		// Sent by the user: marked as dictated.
		await mockOpenAI.setDefaultScenario("plainText");
		await page.getByRole("button", { name: "Send message" }).click();
		await page.waitForURL(/\/conversation\/[a-f0-9]{24}/);
		await expect(page.getByTestId("dictated-mark")).toBeVisible();
	});

	test("without a live model the microphone records a file, as before", async ({
		page,
		db,
		session,
		mockOpenAI,
		request,
	}) => {
		await signIn(db, session.sessionId, "e2e-file-listener-token");
		await liveModel(request, false);
		await page.addInitScript(silentMicrophone);
		await page.goto(`${E2E_APP_BASE}/`);
		await waitForHydration(page);
		await page.getByRole("button", { name: "Start voice recording" }).click();
		// Let the recorder collect a chunk first, as the file-mode spec above does.
		await expect(page.getByTestId("recording-timer")).not.toHaveText("0:00");
		await page.getByRole("button", { name: "Stop and transcribe" }).click();
		await expect(page.getByPlaceholder("Ask anything")).toHaveValue(MOCK_TRANSCRIPT);
		const requests = await mockOpenAI.requests();
		expect(realtimeSessions(requests)).toHaveLength(0);
		expect(transcriptions(requests)).toHaveLength(1);
	});
});
