import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { uploadFileOk } from "../src/main/cdpPolicy.ts";

const ID = "0123456789abcdef0123456789abcdef";

function staged(id = ID, name = "report.pdf") {
	const state = mkdtempSync(join(tmpdir(), "galopin-state-"));
	const dir = join(state, "browser", "playwright-out", "stage", id);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	const file = join(dir, name);
	writeFileSync(file, "x", { mode: 0o600 });
	return { state, dir, file };
}

describe("uploadFileOk accepts the files galopin staged for the Playwright engine", () => {
	it("accepts <state>/browser/playwright-out/stage/<id>/<name>", () => {
		expect(uploadFileOk(staged().file)).toBe(true);
	});

	it("refuses a folder that is not a 32 hex stage id, or not under browser/playwright-out/stage", () => {
		expect(uploadFileOk(staged("not-an-id").file)).toBe(false);
		const state = mkdtempSync(join(tmpdir(), "galopin-state-"));
		const old = join(state, "browser", "stage", ID);
		mkdirSync(old, { recursive: true, mode: 0o700 });
		writeFileSync(join(old, "a.txt"), "x");
		expect(uploadFileOk(join(old, "a.txt"))).toBe(false);
		const dir = join(state, "elsewhere", ID);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(join(dir, "a.txt"), "x");
		expect(uploadFileOk(join(dir, "a.txt"))).toBe(false);
	});

	it("refuses a link, a group-writable stage folder and a missing file", () => {
		const a = staged();
		const link = join(a.dir, "link.txt");
		symlinkSync("/etc/hostname", link);
		expect(uploadFileOk(link)).toBe(false);
		const b = staged();
		chmodSync(b.dir, 0o770);
		expect(uploadFileOk(b.file)).toBe(false);
		expect(uploadFileOk(join(a.dir, "gone.txt"))).toBe(false);
	});

	it("still refuses paths outside the runtime's folders and any ..", () => {
		expect(uploadFileOk("/etc/hostname")).toBe(false);
		expect(uploadFileOk(join(staged().dir, "..", "..", "..", "x"))).toBe(false);
	});
});
