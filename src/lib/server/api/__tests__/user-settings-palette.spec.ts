import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import superjson from "superjson";
import { collections, ready } from "#lib/server/database.ts";
import { authCondition } from "#lib/server/auth.ts";
import { paletteAttributesFor } from "#lib/server/paletteSettings.ts";
import { createTestUser, cleanupTestData } from "./testHelpers";
import { testRequest } from "#lib/server/__tests__/testRequest.ts";
import { GET, POST } from "../../../../routes/api/v2/user/settings/+server";
import { POST as legacyPOST } from "../../../../routes/settings/(nav)/+server";

/**
 * The accent, sidebar and background ride on the settings both endpoints save: validated
 * against the fixed lists, unknown values ignored (not a 400, not a wipe), and
 * an older client that omits them must leave a saved choice alone.
 */
beforeAll(async () => {
	await ready;
});

const post = (locals: App.Locals, body: unknown) =>
	testRequest(POST, {
		path: "/api/v2/user/settings",
		locals,
		method: "POST",
		body: JSON.stringify(body),
		headers: { "Content-Type": "application/json" },
	});

const legacyPost = (locals: App.Locals, body: unknown) =>
	testRequest(legacyPOST, {
		path: "/settings",
		locals,
		method: "POST",
		body: JSON.stringify(body),
		headers: { "Content-Type": "application/json" },
	});

const stored = (locals: App.Locals) => collections.settings.findOne(authCondition(locals));

describe.each([
	["POST /api/v2/user/settings", post],
	["POST /settings (the path the client store saves through)", legacyPost],
])("palette on %s", (_name, save) => {
	beforeEach(async () => {
		await cleanupTestData();
		await collections.settings.deleteMany({});
	}, 20000);

	it("persists a valid accent", async () => {
		const { locals } = await createTestUser();
		expect((await save(locals, { accent: "teal" })).status).toBe(200);
		expect((await stored(locals))?.accent).toBe("teal");
	});

	it("accepts a background tone from an older client and stores nothing for it", async () => {
		const { locals } = await createTestUser();
		for (const neutral of ["neutral", "cool", "warm", "slate", 7]) {
			const res = await save(locals, { accent: "teal", neutral, directPaste: true });
			expect(res.status).toBe(200);
			const s = await stored(locals);
			expect(s && "neutral" in s).toBe(false);
			// The rest of the save still went through.
			expect([s?.accent, s?.directPaste]).toEqual(["teal", true]);
		}
	});

	it("persists the defaults explicitly, so going back to blue sticks", async () => {
		const { locals } = await createTestUser();
		await save(locals, { accent: "teal" });
		await save(locals, { accent: "blue" });
		expect((await stored(locals))?.accent).toBe("blue");
	});

	it("ignores an unknown value instead of failing the save or wiping the choice", async () => {
		const { locals } = await createTestUser();
		await save(locals, { accent: "teal" });
		const res = await save(locals, { accent: "chartreuse", directPaste: true });
		expect(res.status).toBe(200);
		const s = await stored(locals);
		expect(s?.accent).toBe("teal");
		// The rest of the save still went through.
		expect(s?.directPaste).toBe(true);
	});

	it("stores nothing for a first save that names no palette", async () => {
		const { locals } = await createTestUser();
		await save(locals, { directPaste: true });
		const s = await stored(locals);
		expect(s).not.toBeNull();
		expect(s && "accent" in s).toBe(false);
	});

	it("leaves a saved choice alone when a client omits the fields", async () => {
		const { locals } = await createTestUser();
		await save(locals, { accent: "violet" });
		await save(locals, { directPaste: true });
		expect((await stored(locals))?.accent).toBe("violet");
	});
});

describe("GET /api/v2/user/settings palette", () => {
	beforeEach(async () => {
		await cleanupTestData();
		await collections.settings.deleteMany({});
	}, 20000);

	const read = async (locals: App.Locals) =>
		superjson.parse<{ accent: string; neutral?: string }>(
			await (await testRequest(GET, { path: "/api/v2/user/settings", locals })).text()
		);

	it("reports the defaults for a person who never chose", async () => {
		const { locals } = await createTestUser();
		const s = await read(locals);
		expect(s.accent).toBe("blue");
		expect(s).not.toHaveProperty("neutral");
	});

	it("ignores a background tone still stored from before the setting was removed", async () => {
		const { locals, user } = await createTestUser();
		for (const neutral of ["neutral", "cool", "slate"]) {
			await collections.settings.deleteMany({});
			await collections.settings.insertOne({
				userId: user._id,
				accent: "teal",
				neutral,
				createdAt: new Date(),
				updatedAt: new Date(),
				activeModel: "m",
				streamingMode: "smooth",
				directPaste: false,
				hapticsEnabled: true,
			} as never);
			expect(await read(locals)).not.toHaveProperty("neutral");
			expect(await paletteAttributesFor(locals)).toBe('data-accent="teal"');
		}
	});

	it("reports what was chosen", async () => {
		const { locals, user } = await createTestUser();
		await collections.settings.insertOne({
			userId: user._id,
			accent: "orange",
			createdAt: new Date(),
			updatedAt: new Date(),
			// Fields the type requires and this test does not care about.
			activeModel: "m",
			streamingMode: "smooth",
			directPaste: false,
			hapticsEnabled: true,
		} as never);
		const s = await read(locals);
		expect(s.accent).toBe("orange");
	});
});

describe.each([
	["POST /api/v2/user/settings", post],
	["POST /settings", legacyPost],
])("sidebar and background on %s", (_name, save) => {
	beforeEach(async () => {
		await cleanupTestData();
		await collections.settings.deleteMany({});
	}, 20000);

	it("persists valid values and reads them back", async () => {
		const { locals } = await createTestUser();
		expect((await save(locals, { sidebar: "flat", background: "glow" })).status).toBe(200);
		const s = await stored(locals);
		expect([s?.sidebar, s?.background]).toEqual(["flat", "glow"]);
		expect(await paletteAttributesFor(locals)).toBe('data-sidebar="flat" data-background="glow"');
	});

	it("ignores unknown values and leaves a saved choice alone", async () => {
		const { locals } = await createTestUser();
		await save(locals, { sidebar: "flat", background: "bold" });
		expect((await save(locals, { sidebar: "wide", background: 9 })).status).toBe(200);
		const s = await stored(locals);
		expect([s?.sidebar, s?.background]).toEqual(["flat", "bold"]);
		// An older client that omits them changes nothing either.
		await save(locals, { accent: "teal" });
		const t = await stored(locals);
		expect([t?.sidebar, t?.background]).toEqual(["flat", "bold"]);
	});
});

describe("sidebar and background defaults", () => {
	beforeEach(async () => {
		await cleanupTestData();
		await collections.settings.deleteMany({});
	}, 20000);

	it("a user with settings saved before these fields existed reads contrast / none", async () => {
		const { locals } = await createTestUser();
		await post(locals, { accent: "teal" });
		const body = superjson.parse<{ sidebar: string; background: string }>(
			await (await testRequest(GET, { path: "/api/v2/user/settings", locals })).text()
		);
		expect([body.sidebar, body.background]).toEqual(["contrast", "none"]);
		expect(await paletteAttributesFor(locals)).toBe('data-accent="teal"');
	});
});

describe("paletteAttributesFor (the server-rendered <html>)", () => {
	beforeEach(async () => {
		await cleanupTestData();
		await collections.settings.deleteMany({});
	}, 20000);

	it("is empty for the defaults and for a person with no settings", async () => {
		const { locals } = await createTestUser();
		expect(await paletteAttributesFor(locals)).toBe("");
		await post(locals, { accent: "blue" });
		expect(await paletteAttributesFor(locals)).toBe("");
	});

	it("carries only what differs from the default", async () => {
		const { locals } = await createTestUser();
		await post(locals, { accent: "teal" });
		expect(await paletteAttributesFor(locals)).toBe('data-accent="teal"');
		await post(locals, { accent: "teal", sidebar: "flat" });
		expect(await paletteAttributesFor(locals)).toBe('data-accent="teal" data-sidebar="flat"');
	});

	it("never throws: a request with no identity renders the default", async () => {
		expect(await paletteAttributesFor({} as App.Locals)).toBe("");
	});
});
