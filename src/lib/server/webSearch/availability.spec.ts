import { describe, expect, it } from "vitest";

import { cardDefault, searchDefault, searchState } from "./availability";

describe("cardDefault", () => {
	it("reads the card's default, and null when an older gateway sends none", () => {
		expect(cardDefault({ default: true })).toBe(true);
		expect(cardDefault({ default: false })).toBe(false);
		expect(cardDefault({ unified: true })).toBeNull();
		expect(cardDefault(null)).toBeNull();
		expect(cardDefault(undefined)).toBeNull();
	});
});

describe("searchDefault", () => {
	it("is the group's default backend", () => {
		expect(
			searchDefault([
				{ id: "exa", isDefault: false },
				{ id: "jina", isDefault: true },
			])
		).toEqual({ defaultBackend: "jina", available: true });
	});

	it("is off for a group with no default, even with backends granted", () => {
		expect(
			searchDefault([
				{ id: "exa", isDefault: false },
				{ id: "jina", isDefault: false },
			])
		).toEqual({ defaultBackend: null, available: false });
	});

	it("counts any granted backend on an older gateway", () => {
		expect(searchDefault([{ id: "exa", isDefault: null }])).toEqual({
			defaultBackend: null,
			available: true,
		});
		expect(searchDefault([])).toEqual({ defaultBackend: null, available: false });
	});
});

describe("searchState", () => {
	it("tells a failed listing from an empty one, and off from on", () => {
		expect(searchState(null)).toBe("unknown");
		expect(searchState([])).toBe("none");
		expect(searchState([{ id: "exa", isDefault: false }])).toBe("off");
		expect(searchState([{ id: "exa", isDefault: true }])).toBe("on");
		expect(searchState([{ id: "exa", isDefault: null }])).toBe("on");
	});
});
