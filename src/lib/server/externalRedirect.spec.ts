import { describe, expect, it } from "vitest";
import { externalRedirect } from "./externalRedirect.ts";

describe("externalRedirect", () => {
	it("answers 302 with the absolute address in Location and no body", async () => {
		const res = externalRedirect("https://idp.example/authorize?client_id=x&state=a%20b");
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			"https://idp.example/authorize?client_id=x&state=a%20b"
		);
		expect(await res.text()).toBe("");
	});

	it("takes a URL object and another status", () => {
		const res = externalRedirect(new URL("https://idp.example/logout"), 303);
		expect(res.status).toBe(303);
		expect(res.headers.get("Location")).toBe("https://idp.example/logout");
	});
});
