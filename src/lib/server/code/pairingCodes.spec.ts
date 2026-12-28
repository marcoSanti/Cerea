import { ObjectId } from "mongodb";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const database = await import("#lib/server/database.ts");
const { mintPairingCode, consumePairingCode, PAIRING_CODE_TTL_MS, PAIRING_CODES_PER_USER } =
	await import("./pairingCodes");

const SESSION = "session-hash";

const rows = () => database.collections.codePairingCodes.find({}).toArray();

beforeAll(async () => {
	await database.ready;
});
beforeEach(async () => {
	await database.collections.sessions.insertOne({
		_id: new ObjectId(),
		sessionId: SESSION,
		userId: new ObjectId(),
		createdAt: new Date(),
		updatedAt: new Date(),
		expiresAt: new Date(Date.now() + 3_600_000),
	});
});
afterEach(async () => {
	await database.collections.codePairingCodes.deleteMany({});
	await database.collections.sessions.deleteMany({ sessionId: SESSION });
});

describe("pairing codes", () => {
	const user = new ObjectId();

	it("is stored only as its hash", async () => {
		const { code, expiresAt } = await mintPairingCode(user, SESSION);
		expect(code).toMatch(/^cerea_pc_[\w-]{43}$/);
		const [row] = await rows();
		expect(row._id).toMatch(/^[0-9a-f]{64}$/);
		expect(row.expiresAt).toEqual(expiresAt);
		expect(expiresAt.getTime() - row.createdAt.getTime()).toBe(PAIRING_CODE_TTL_MS);
		expect(JSON.stringify(row)).not.toContain(code.slice("cerea_pc_".length));
	});

	it("is used up once, also when presented twice at once", async () => {
		const { code } = await mintPairingCode(user, SESSION);
		const both = await Promise.all([
			consumePairingCode(user, code),
			consumePairingCode(user, code),
		]);
		expect(both.filter(Boolean)).toEqual([{}]);
		expect(await consumePairingCode(user, code)).toBeNull();
	});

	it("ends when it expires", async () => {
		const now = new Date();
		const { code } = await mintPairingCode(user, SESSION, now);
		const at = (ms: number) => new Date(now.getTime() + ms);
		expect(await consumePairingCode(user, code, at(PAIRING_CODE_TTL_MS))).toBeNull();
		expect(await consumePairingCode(user, code, at(PAIRING_CODE_TTL_MS - 1))).toEqual({});
	});

	it("is refused to another user, and stays its owner's", async () => {
		const { code } = await mintPairingCode(user, SESSION);
		expect(await consumePairingCode(new ObjectId(), code)).toBeNull();
		expect(await consumePairingCode(user, code)).toEqual({});
	});

	it("is not minted without a sign-in", async () => {
		await expect(mintPairingCode(user, "")).rejects.toThrow();
		expect(await rows()).toHaveLength(0);
	});

	it("is worth nothing once its sign-in is gone or has expired", async () => {
		const gone = (await mintPairingCode(user, "no-such-session")).code;
		expect(await consumePairingCode(user, gone)).toBeNull();
		const { code } = await mintPairingCode(user, SESSION);
		await database.collections.sessions.updateOne(
			{ sessionId: SESSION },
			{ $set: { expiresAt: new Date(Date.now() - 1000) } }
		);
		expect(await consumePairingCode(user, code)).toBeNull();
	});

	it("keeps only a user's newest ten", async () => {
		const start = Date.now() - 60_000;
		const minted: string[] = [];
		for (let i = 0; i < PAIRING_CODES_PER_USER + 2; i++) {
			minted.push((await mintPairingCode(user, SESSION, new Date(start + i * 1000))).code);
		}
		const other = new ObjectId();
		await mintPairingCode(other, SESSION);
		expect(await rows()).toHaveLength(PAIRING_CODES_PER_USER + 1);
		for (const code of minted.slice(0, 2)) {
			expect(await consumePairingCode(user, code)).toBeNull();
		}
		expect(await consumePairingCode(user, minted[2])).toEqual({});
		expect(await consumePairingCode(user, minted[PAIRING_CODES_PER_USER + 1])).toEqual({});
	});
});
