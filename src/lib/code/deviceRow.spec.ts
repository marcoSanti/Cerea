import { describe, expect, it } from "vitest";
import type { ComputerItem } from "#lib/api/v3/computers.ts";
import { connectorsRow } from "#lib/code/deviceRow.ts";

const computer = (runMode?: string) =>
	({
		id: "c1",
		name: "Mac",
		online: false,
		createdAt: "2026-12-26T10:00:00.000Z",
		...(runMode ? { runMode } : {}),
	}) as ComputerItem;

describe("a connectors computer's row", () => {
	it("says that the desktop app runs it only when the computer does", () => {
		expect(connectorsRow(computer("desktop_app")).desktopApp).toBe(true);
		expect(connectorsRow(computer("terminal")).desktopApp).toBeUndefined();
		expect(connectorsRow(computer()).desktopApp).toBeUndefined();
	});
});
