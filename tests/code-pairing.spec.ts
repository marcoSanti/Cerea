/**
 * Pairing with a code, with nothing stubbed: the Pair dialog of a signed-in user prints one, the
 * real `galopin` sends it from the file `enroll` keeps, and the computer is paired with no click.
 * galopin says it is an agent computer with or without opencode on PATH, so this needs only Go.
 */
import { randomUUID } from "node:crypto";
import { test, expect, E2E_APP_BASE, openComputers, sidebarComputer } from "./fixtures";
import { seedUser, startMachine, type Machine } from "./machineHarness";

let machine: Machine | null = null;

test.afterEach(async () => {
	await machine?.stop();
	machine = null;
});

test("a computer started with a pairing code needs no Confirm", async ({ page, db, session }) => {
	test.setTimeout(180_000);
	const sub = `e2e-${randomUUID()}`;
	const userId = await seedUser(db, session.sessionId, sub);
	await page.goto(`${E2E_APP_BASE}/code`);
	await page
		.getByRole("button", { name: /^Pair a (new )?computer$/ })
		.filter({ visible: true })
		.first()
		.click();
	const dialog = page.getByRole("dialog");
	const command = dialog.getByTestId("galopin-enroll-command");
	await expect(command).toContainText("GALOPIN_PAIR_CODE=");
	const code =
		/GALOPIN_PAIR_CODE='(cerea_pc_[\w-]{43})'/.exec(await command.innerText())?.[1] ?? "";
	expect(code).not.toBe("");

	machine = await startMachine({ sub, pairingCode: code });
	const { name } = machine;
	await expect
		.poll(async () => (await db.collection("codeDevices").findOne({ userId, name }))?.status, {
			timeout: 60_000,
		})
		.toBe("paired");
	expect((await db.collection("codeDevices").findOne({ userId, name }))?.pairedVia).toBe("code");
	expect(await db.collection("codePairingCodes").countDocuments({ userId })).toBe(0);
	// The dialog closes by itself, as after a Confirm.
	await expect(dialog).toHaveCount(0, { timeout: 30_000 });
	await openComputers(page);
	await expect(sidebarComputer(page, name)).toBeVisible();
	await expect(page.getByRole("button", { name: "Confirm this computer" })).toHaveCount(0);
	expect(machine.logs()).not.toContain(code);
});
