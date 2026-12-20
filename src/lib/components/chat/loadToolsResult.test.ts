import { describe, expect, it } from "vitest";
import { loadedConnectorNames, wasLoaded } from "./loadToolsResult.ts";

describe("loadedConnectorNames", () => {
	it("reads real names, including dots and parentheses", () => {
		const text =
			"Loaded ikmail (Infomaniak Mail). Its tools are available from now on: a.\nMaps v1.2 is already loaded: route.\nNotion: the person needs to sign in.";
		expect(loadedConnectorNames(text)).toEqual(["ikmail (Infomaniak Mail)", "Maps v1.2"]);
	});
});

describe("wasLoaded", () => {
	it("matches exact names case-insensitively and by prefix from 3 characters", () => {
		expect(wasLoaded(" MAPS ", ["maps"])).toBe(true);
		expect(wasLoaded("ikmail", ["ikmail (Infomaniak Mail)"])).toBe(true);
		expect(wasLoaded("ik", ["ikmail (Infomaniak Mail)"])).toBe(false);
		expect(wasLoaded("Notion", ["Maps"])).toBe(false);
		expect(wasLoaded("", ["Maps"])).toBe(false);
	});
});
