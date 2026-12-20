import { describe, expect, it } from "vitest";
import { OpError } from "#lib/types/machineProtocol.ts";
import { describeListingFailure } from "./tools";

describe("describeListingFailure: what the chat is told about a connector that would not list", () => {
	const reason = (message: string) => describeListingFailure(new Error(message));

	it("says a command that is not there did not start", () => {
		expect(
			describeListingFailure(
				new OpError(
					"unavailable",
					'cannot start stagehand: npx: exec: "npx": executable file not found in $PATH'
				)
			)
		).toBe("it did not start (the command or its interpreter was not found on that computer)");
	});

	it("says a node script whose node is missing did not start", () => {
		expect(
			describeListingFailure(
				new OpError(
					"unavailable",
					"cannot start playwright: exit status 127: env: node: No such file or directory"
				)
			)
		).toBe("it did not start (the command or its interpreter was not found on that computer)");
	});

	it("says a server that ended while it started exited as it started", () => {
		expect(reason("cannot start demo: exit status 1: Error: boom")).toBe("it exited as it started");
		expect(
			reason(
				"SdkError: Version negotiation failed: the connection closed during the server/discover probe (this transport probed in place)"
			)
		).toBe("it exited as it started");
		expect(reason("The local server crashed: exit status 3")).toBe("it exited as it started");
	});

	it("says a computer that is off or unconfirmed is not connected", () => {
		expect(reason("This machine is not connected.")).toBe(
			"that computer is not connected right now"
		);
		expect(reason("This machine is not confirmed yet.")).toBe(
			"that computer is not connected right now"
		);
	});

	it("keeps the classes it already had", () => {
		expect(reason("Timed out waiting for mcp.open to answer.")).toBe(
			"the server did not answer in time"
		);
		expect(reason("HTTP 401 Unauthorized")).toContain("refused the credential");
		expect(reason("something else entirely")).toBe(
			"the server could not be reached or did not answer as an MCP server"
		);
	});

	it("never repeats the raw message: no path, command or output reaches the chat", () => {
		const text = describeListingFailure(
			new OpError(
				"unavailable",
				'cannot start stagehand: /Users/paolo/secret/bin/npx: exec: "/Users/paolo/secret/bin/npx": executable file not found in $PATH'
			)
		);
		expect(text).not.toMatch(/paolo|secret|npx|\/Users/);
	});
});
