import { ObjectId } from "mongodb";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const database = await import("#lib/server/database.ts");
const { mintPairingCode, consumePairingCode, PAIRING_CODE_TTL_MS } = await import("./pairingCodes");

const rows = () => database.collections.codePairingCodes.find({}).toArray();

beforeAll(async () => {
	await database.ready;
});
afterEach(async () => {
	await database.collections.codePairingCodes.deleteMany({});
});

describe("pairing codes", () => {
	const user = new ObjectId();

	it("is stored only as its hash", async () => {
		const { code, expiresAt } = await mintPairingCode(user);
		expect(code).toMatch(/^cerea_pc_[\w-]{43}$/);
		const [row] = await rows();
		expect(row._id).toMatch(/^[0-9a-f]{64}$/);
		expect(row.expiresAt).toEqual(expiresAt);
		expect(expiresAt.getTime() - row.createdAt.getTime()).toBe(PAIRING_CODE_TTL_MS);
		expect(JSON.stringify(row)).not.toContain(code.slice("cerea_pc_".length));
	});

	it("is used up once, also when presented twice at once", async () => {
		const { code } = await mintPairingCode(user);
		const both = await Promise.all([
			consumePairingCode(user, code),
			consumePairingCode(user, code),
		]);
		expect(both.sort()).toEqual([false, true]);
		expect(await consumePairingCode(user, code)).toBe(false);
	});

	it("ends when it expires", async () => {
		const now = new Date();
		const { code } = await mintPairingCode(user, now);
		const at = (ms: number) => new Date(now.getTime() + ms);
		expect(await consumePairingCode(user, code, at(PAIRING_CODE_TTL_MS))).toBe(false);
		expect(await consumePairingCode(user, code, at(PAIRING_CODE_TTL_MS - 1))).toBe(true);
	});

	it("is refused to another user, and stays its owner's", async () => {
		const { code } = await mintPairingCode(user);
		expect(await consumePairingCode(new ObjectId(), code)).toBe(false);
		expect(await consumePairingCode(user, code)).toBe(true);
	});
});
