import { describe, expect, it } from "vitest";
import { OpError } from "#lib/types/machineProtocol.ts";
import { isSessionAlreadyGone, readableBackendMessage } from "./sessionRemoval";

describe("isSessionAlreadyGone", () => {
	it("counts not_found as gone", () => {
		expect(isSessionAlreadyGone(new OpError("not_found", "session not found"))).toBe(true);
	});
	it("counts opencode's SessionNotFoundError 404 as gone", () => {
		const raw =
			'opencode DELETE /api/session/ses_1: status 404: {"_tag":"SessionNotFoundError","sessionID":"ses_1"}';
		expect(isSessionAlreadyGone(new OpError("backend", raw))).toBe(true);
	});
	it("does not hide other errors", () => {
		expect(
			isSessionAlreadyGone(new OpError("backend", "opencode DELETE /x: status 500: boom"))
		).toBe(false);
		expect(isSessionAlreadyGone(new Error("status 404"))).toBe(false);
	});
});

describe("readableBackendMessage", () => {
	it("hides the raw request line and JSON", () => {
		const out = readableBackendMessage(
			'opencode DELETE /api/session/ses_1: status 500: {"_tag":"X"}'
		);
		expect(out).toBe("The computer could not do that (status 500). Try again.");
		expect(out).not.toContain("{");
	});
	it("keeps a message the body carries", () => {
		expect(
			readableBackendMessage('opencode POST /a: status 400: {"message":"Session is busy."}')
		).toBe("Session is busy.");
	});
	it("leaves other text alone", () => {
		expect(readableBackendMessage("the computer is offline")).toBe("the computer is offline");
	});
});
