/**
 * Saving files of the chat into a shared folder, against a real `galopin run --connectors-only`
 * with a folder shared with **Allow changes**. The chat reads a Word file from the folder, edits
 * it with `doc_edit` (the document service is a mock that answers a real .docx), and saves it back;
 * attached files are saved as new ones; a file changed on disk meanwhile is not replaced. A
 * replaced file is put back with the line's Undo, from the copy galopin kept.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { ObjectId } from "mongodb";
import type { Page } from "playwright/test";
import { test, expect, E2E_APP_URL, waitForHydration } from "./fixtures";
import { seedUser, startMachine, type Machine } from "./machineHarness";
import { MOCK_DOCUMENTS_PORT } from "./mock-documents.ts";
import { docx } from "./real-docx.ts";
import { tinyXlsx } from "../src/lib/server/mcp/resultFilesFixtures.ts";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpRbgAAAABJRU5ErkJggg==",
	"base64"
);

test.use({ deviceScaleFactor: 2 });

test.describe("saving files of the chat into a shared folder", () => {
	test.describe.configure({ timeout: 240_000 });
	let machine: Machine | null = null;
	let folder = "";
	test.afterEach(async () => {
		await machine?.stop();
		machine = null;
		if (folder) rmSync(folder, { recursive: true, force: true });
	});

	/** A paired computer sharing `folder`, and a chat that has its connector loaded. */
	async function openChat({
		page,
		db,
		session,
		mockOpenAI,
		folder,
	}: {
		page: Page;
		db: import("mongodb").Db;
		session: { sessionId: string };
		mockOpenAI: import("./fixtures").MockOpenAIControl;
		folder: string;
	}) {
		const sub = `e2e-${randomUUID()}`;
		const userId = await seedUser(db, session.sessionId, sub);
		machine = await startMachine({
			sub,
			connectorsOnly: true,
			sharedFolder: folder,
			sharedFolderWritable: true,
		});
		await expect
			.poll(
				async () => (await db.collection("codeDevices").findOne({ name: machine?.name }))?.status,
				{ timeout: 30_000 }
			)
			.toBe("paired");
		const device = await db.collection("codeDevices").findOne({ name: machine.name });
		await db
			.collection("connectorSwitches")
			.insertOne({ userId, on: [`local:${String(device?._id)}:cerea-files`], off: [] } as never);
		const approval = (policy: "always-allow" | "manual") =>
			db.collection("settings").updateOne({ userId }, { $set: { toolApprovalPolicy: policy } });
		await approval("always-allow");

		const res = await page.request.post(`${E2E_APP_URL}/conversation`, {
			headers: { origin: E2E_APP_URL, "content-type": "application/json" },
			data: { model: "test-org/test-model" },
		});
		const conversationId = ((await res.json()) as { conversationId: string }).conversationId;
		await page.goto(`${E2E_APP_URL}/conversation/${conversationId}`);
		await waitForHydration(page);
		const chat = chatDriver(page, db, mockOpenAI, conversationId);

		await chat.turn("load_tools", { connectors: ["cerea-files"] });

		return { ...chat, approval };
	}

	test("edited, new and changed-on-disk files", async ({
		page,
		request,
		db,
		session,
		mockOpenAI,
	}) => {
		folder = realpathSync(mkdtempSync(join(tmpdir(), "shared-save-")));
		const original = docx("Closing paragraph.");
		const edited = docx("Edited in the chat.");
		writeFileSync(join(folder, "report.docx"), original);
		writeFileSync(join(folder, "minutes.docx"), original);
		await request.post(`http://127.0.0.1:${MOCK_DOCUMENTS_PORT}/__control/reset`, { data: {} });
		await request.post(`http://127.0.0.1:${MOCK_DOCUMENTS_PORT}/__control/edit-result`, {
			data: { base64: edited.toString("base64") },
		});

		const chat = await openChat({ page, db, session, mockOpenAI, folder });
		const { approval } = chat;

		// (a) Read a Word file from the folder, change the chat's copy, save it back.
		await chat.turn("read_document", { path: join(folder, "report.docx") });
		await chat.turn("doc_edit", {
			file: "report.docx",
			operations: [{ op: "replace_text", find: "Closing", replace: "Edited" }],
		});
		const saved = await chat.turn("write_file", {
			path: join(folder, "report.docx"),
			content: { $file: "/mnt/data/report.docx" },
			overwrite: true,
		});
		expect(saved).toContain("Wrote");
		const onDisk = readFileSync(join(folder, "report.docx"));
		expect(onDisk.equals(edited)).toBe(true);
		expect(strFromU8(unzipSync(onDisk)["word/document.xml"])).toContain("Edited in the chat.");

		// (b) New files of the chat, saved as they are.
		const xlsx = tinyXlsx();
		await page.getByLabel("Upload file").setInputFiles([
			{
				name: "figures.xlsx",
				mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
				buffer: xlsx,
			},
			{ name: "chart.png", mimeType: "image/png", buffer: PNG },
		]);
		await expect(page.getByText("figures.xlsx")).toBeVisible();
		await chat.turn("write_file", {
			path: join(folder, "figures.xlsx"),
			content: { $file: "/mnt/data/figures.xlsx" },
		});
		expect(readFileSync(join(folder, "figures.xlsx")).equals(xlsx)).toBe(true);
		await chat.turn("write_file", {
			path: join(folder, "chart.png"),
			content: { $file: "/mnt/data/chart.png" },
		});
		expect(readFileSync(join(folder, "chart.png")).equals(PNG)).toBe(true);

		// (c) Changed on the computer after the chat read it: the save is refused.
		await chat.turn("read_document", { path: join(folder, "minutes.docx") });
		const theirs = docx("Changed on the computer.");
		writeFileSync(join(folder, "minutes.docx"), theirs);
		const refused = await chat.turn("write_file", {
			path: join(folder, "minutes.docx"),
			content: { $file: "/mnt/data/report.docx" },
			overwrite: true,
		});
		expect(refused).toContain("changed since it was read");
		expect(readFileSync(join(folder, "minutes.docx")).equals(theirs)).toBe(true);

		// (d) The same kind of save behind an approval card.
		await approval("manual");
		await chat.start("write_file", {
			path: join(folder, "chart.png"),
			content: { $file: "/mnt/data/figures.xlsx" },
			overwrite: true,
		});
		const card = page.locator("[data-ask-card]").last();
		await expect(card).toBeVisible({ timeout: 60_000 });
		await card.getByRole("button", { name: "Show details" }).click();
		const details = card.getByTestId("approval-details");
		await expect(details).toContainText("chart.png");
		await expect(details).toContainText('"$file": "/mnt/data/figures.xlsx"');
		await expect(details).toContainText('"overwrite": true');
		expect(readFileSync(join(folder, "chart.png")).equals(PNG)).toBe(true);
		await card.screenshot({ path: "/tmp/c449-card.png" });
		await card.getByRole("button", { name: "Allow once" }).click();
		expect(await chat.answer()).toContain("Wrote");
		expect(readFileSync(join(folder, "chart.png")).equals(xlsx)).toBe(true);
	});

	test("a replaced file is put back with Undo, unless it changed again", async ({
		page,
		request,
		db,
		session,
		mockOpenAI,
	}) => {
		folder = realpathSync(mkdtempSync(join(tmpdir(), "shared-undo-")));
		const original = docx("Closing paragraph.");
		const edited = docx("Edited in the chat.");
		writeFileSync(join(folder, "report.docx"), original);
		writeFileSync(join(folder, "minutes.docx"), original);
		await request.post(`http://127.0.0.1:${MOCK_DOCUMENTS_PORT}/__control/reset`, { data: {} });
		await request.post(`http://127.0.0.1:${MOCK_DOCUMENTS_PORT}/__control/edit-result`, {
			data: { base64: edited.toString("base64") },
		});
		const chat = await openChat({ page, db, session, mockOpenAI, folder });

		await chat.turn("read_document", { path: join(folder, "report.docx") });
		await chat.turn("doc_edit", {
			file: "report.docx",
			operations: [{ op: "replace_text", find: "Closing", replace: "Edited" }],
		});
		await chat.turn("write_file", {
			path: join(folder, "report.docx"),
			content: { $file: "/mnt/data/report.docx" },
			overwrite: true,
		});
		expect(readFileSync(join(folder, "report.docx")).equals(edited)).toBe(true);

		const line = page.getByTestId("file-undo").last();
		await expect(line).toContainText("Replaced report.docx");
		const undo = line.getByRole("button", { name: "Undo" });
		await expect(undo).toHaveAttribute("title", join(folder, "report.docx"));
		await line.scrollIntoViewIfNeeded();
		await page.screenshot({ path: "/tmp/undo-desktop.png" });
		const desktop = page.viewportSize() ?? { width: 1280, height: 720 };
		await page.setViewportSize({ width: 390, height: 844 });
		await line.scrollIntoViewIfNeeded();
		await expect(undo).toBeInViewport();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
		).toBe(true);
		await page.screenshot({ path: "/tmp/undo-phone.png" });
		await page.setViewportSize(desktop);

		await undo.click();
		await expect(line).toContainText("Undone: the earlier version is back");
		expect(readFileSync(join(folder, "report.docx")).equals(original)).toBe(true);
		await line.scrollIntoViewIfNeeded();
		await page.screenshot({ path: "/tmp/undo-done.png" });

		await page.reload();
		await waitForHydration(page);
		await expect(line).toContainText("Undone: the earlier version is back");
		await expect(line.getByRole("button")).toHaveCount(0);

		// Changed on the computer after the replacement: Undo refuses and writes nothing.
		await chat.turn("read_document", { path: join(folder, "minutes.docx") });
		await chat.turn("write_file", {
			path: join(folder, "minutes.docx"),
			content: { $file: "/mnt/data/report.docx" },
			overwrite: true,
		});
		const theirs = docx("Changed on the computer.");
		writeFileSync(join(folder, "minutes.docx"), theirs);
		const second = page.getByTestId("file-undo").last();
		await expect(second).toContainText("Replaced minutes.docx");
		await second.getByRole("button", { name: "Undo" }).click();
		await expect(second.getByRole("alert")).toContainText("changed again since");
		expect(readFileSync(join(folder, "minutes.docx")).equals(theirs)).toBe(true);
	});
});

/** Turns whose scripted model makes one tool call; each answers with the tool's text or error. */
function chatDriver(
	page: Page,
	db: import("mongodb").Db,
	mockOpenAI: import("./fixtures").MockOpenAIControl,
	conversationId: string
) {
	let turns = 0;
	const start = async (tool: string, args: object) => {
		turns += 1;
		await mockOpenAI.setScenario(conversationId, {
			toolCalls: [{ id: `call_${turns}`, name: tool, arguments: JSON.stringify(args) }],
			content: [`Done ${turns}.`],
			finishReason: "stop",
		});
		await page.getByPlaceholder("Ask anything").fill(`go ${turns}`);
		await page.getByRole("button", { name: "Send message" }).click();
	};
	const answer = async () => {
		let found = "";
		await expect
			.poll(
				async () => {
					const conv = await db
						.collection("conversations")
						.findOne({ _id: new ObjectId(conversationId) });
					const text = JSON.stringify(conv?.messages ?? []);
					if (!text.includes(`Done ${turns}.`)) return "";
					found =
						[...text.matchAll(/"(?:outputs":\[\{"text|message)":"((?:[^"\\]|\\.)*)"/g)]
							.map((m) => m[1])
							.at(-1) ?? "none";
					return found;
				},
				{ timeout: 60_000 }
			)
			.not.toBe("");
		return found;
	};
	return {
		start,
		answer,
		turn: async (tool: string, args: object) => {
			await start(tool, args);
			return answer();
		},
	};
}
