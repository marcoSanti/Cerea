import { describe, expect, it } from "vitest";
import { codeAgentsAllowed, confirmationOf, readAccount } from "../src/main/account.ts";

describe("what the account and the server say", () => {
	it("reads the per-user coding-agents flag, with or without superjson's wrapper", () => {
		expect(codeAgentsAllowed({ json: { codeAgentsEnabled: true } })).toBe(true);
		expect(codeAgentsAllowed({ json: { codeAgentsEnabled: false }, meta: {} })).toBe(false);
		expect(codeAgentsAllowed({ codeAgentsEnabled: false })).toBe(false);
		expect(codeAgentsAllowed({ json: {} })).toBeUndefined();
		expect(codeAgentsAllowed(undefined)).toBeUndefined();
		expect(codeAgentsAllowed("<html>")).toBeUndefined();
	});

	it("tells pending from confirmed by this computer's name", () => {
		const list = (...d: { name: string; status: string }[]) => ({ json: { devices: d } });
		expect(confirmationOf(list({ name: "Mac", status: "pending" }), "mac")).toBe("pending");
		expect(confirmationOf(list({ name: "Mac", status: "paired" }), "Mac")).toBe("confirmed");
		// a fresh pairing beside an older confirmed one is still waiting
		expect(
			confirmationOf(
				list({ name: "Mac", status: "paired" }, { name: "Mac", status: "pending" }),
				"Mac"
			)
		).toBe("pending");
		// another computer's row says nothing about this one
		expect(confirmationOf(list({ name: "Other", status: "pending" }), "Mac")).toBe("unknown");
		expect(confirmationOf(list(), "Mac")).toBe("unknown");
		expect(confirmationOf(undefined, "Mac")).toBe("unknown");
		expect(confirmationOf({ json: { error: "no" } }, "Mac")).toBe("unknown");
	});

	it("asks for the device list only for an agent computer on an account that may use agents", async () => {
		const asked: string[] = [];
		const get = (flag: boolean | undefined) => async (path: string) => {
			asked.push(path);
			if (path.endsWith("feature-flags"))
				return flag === undefined ? undefined : { json: { codeAgentsEnabled: flag } };
			return { json: { devices: [{ name: "Mac", status: "pending" }] } };
		};
		expect(await readAccount(get(true), "Mac", false)).toEqual({
			codeAgents: "allowed",
			confirmation: "unknown",
		});
		expect(asked).toEqual(["/api/v2/feature-flags"]);
		asked.length = 0;
		expect(await readAccount(get(true), "Mac", true)).toEqual({
			codeAgents: "allowed",
			confirmation: "pending",
		});
		asked.length = 0;
		expect(await readAccount(get(false), "Mac", true)).toEqual({
			codeAgents: "not-allowed",
			confirmation: "unknown",
		});
		expect(asked).toEqual(["/api/v2/feature-flags"]);
		// signed out or an older server: nothing is claimed
		expect((await readAccount(get(undefined), "Mac", false)).codeAgents).toBe("unknown");
		const failing = async () => {
			throw new Error("offline");
		};
		expect(await readAccount(failing, "Mac", true)).toEqual({
			codeAgents: "unknown",
			confirmation: "unknown",
		});
	});
});
