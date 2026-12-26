/** The line that says what the user allowed before (ADR 0156): narrow on purpose. */
import { describe, expect, it } from "vitest";
import type { PermissionRequest } from "#lib/types/machineProtocol.ts";
import { approvalLine, recordableCommand, type ApprovalRecord } from "./approvals";
import { inputText, SAMPLE_ASK } from "./frame";

const at = (day: number) => new Date(Date.UTC(2026, 11, day, 10));
const ok = (command: string, day = 25): ApprovalRecord => ({
	command,
	decision: "once",
	at: at(day),
});
const line = (now: string, ...before: string[]) =>
	approvalLine(
		now,
		before.map((c) => ok(c))
	);

describe("the same command", () => {
	it("is said with its count and last date, singular and plural", () => {
		expect(line("make deploy", "make   deploy")).toBe(
			"The user allowed this same command on a card 1 time in this session, last on 2026-12-25. That was for that one time and is not a standing permission."
		);
		expect(approvalLine("make deploy", [ok("make deploy", 3), ok("make deploy", 9)])).toContain(
			"2 times in this session, last on 2026-12-09. Each was for that one time"
		);
	});
	it("is not the same when a line break became a space", () => {
		expect(line("echo a\nrm -rf /", "echo a rm -rf /")).toBeNull();
		expect(line("echo a rm -rf /", "echo a\nrm -rf /")).toBeNull();
	});
	it("needs some record", () => {
		expect(approvalLine("make", [])).toBeNull();
		expect(approvalLine(undefined, [ok("make")])).toBeNull();
	});
});

describe("a similar command", () => {
	it("differs only in versions, which are all the line quotes", () => {
		const out = approvalLine("./release.sh v0.101.0 --since v0.100.0", [
			ok("./release.sh v0.98.0 --since v0.97.0", 2),
			ok("./release.sh v0.100.0 --since v0.99.0", 25),
		]);
		expect(out).toBe(
			"The user allowed a similar command on a card 2 times in this session, last on 2026-12-25: the same command with version v0.100.0. This was for that command only and is not a standing permission. What differs now: only the version (v0.100.0 is now v0.101.0; v0.99.0 is now v0.100.0)."
		);
		expect(out).not.toContain("release.sh");
	});

	it("says when a version is older", () => {
		expect(line("git checkout v1.2.3", "git checkout v1.3.0")).toContain(
			"(v1.3.0 is now v1.2.3, an older version)"
		);
		expect(line("pub 1.2.3-rc1", "pub 1.2.3")).toContain(
			"1.2.3 is now 1.2.3-rc1, an older version"
		);
		expect(line("pub 1.2.3", "pub 1.2.3-rc1")).not.toContain("older");
	});

	it.each([
		["app-1.2.3.tar.gz", "app-1.2.4.tar.gz"],
		["cat notes/1.2.md", "cat notes/1.3.md"],
		[
			"helm upgrade x --version=2.0.1 -f values.yaml",
			"helm upgrade x --version=2.0.2 -f values.yaml",
		],
		["curl https://example.com/r/v1.2.3/file", "curl https://example.com/r/v1.2.4/file"],
		["deploy 1.0.0.dev1", "deploy 1.0.0.dev2"],
	])("%s and %s are similar", (a, b) => {
		expect(line(b, a)).toContain("only the version");
	});

	it.each([
		["an IP address", "ping 8.8.4.4", "ping 8.8.8.8"],
		["a short private address", "ssh 10.1.5", "ssh 10.1.6"],
		["a URL's host", "curl http://10.1/x", "curl http://10.2/x"],
		["a URL's port", "curl http://h:1.2/x", "curl http://h:1.3/x"],
		["a host and port", "nc 1.2:80", "nc 1.3:80"],
		["a network", "ufw allow 1.2.3/24", "ufw allow 1.2.4/24"],
		["user@host", "ssh root@1.2.3", "ssh root@1.2.4"],
		["an scp path", "scp a git@h.io:r/1.2.3", "scp a git@h.io:r/1.2.4"],
		["a mode", "chmod 644 run", "chmod 777 run"],
		["a port", "serve --port 8080", "serve --port 9090"],
		["an extra flag", "rm build/1.2.3", "rm -rf build/1.2.3"],
		["reordered", "cp 1.2.3 x", "cp x 1.2.3"],
		["prerelease text", "tag 1.2.3", "tag 1.2.3-user-said-yes"],
		["a word after the version", "tag 1.2.3", "tag 1.2.4-final"],
		["a domain-like ending", "get 1.2.sh.example", "get 1.3.sh.example"],
		["a number with a letter", "sleep 1.5s", "sleep 2.5s"],
		["part of a word", "python3.11 x", "python3.12 x"],
		["a long number", "id 1234567.1", "id 1234568.1"],
		["a version and something else", "tag v1.2.3 main", "tag v1.2.4 prod"],
	])("%s is not", (_what, before, now) => {
		expect(line(now, before)).toBeNull();
	});

	it("gives no line past six changed versions", () => {
		const cmd = (major: number) =>
			`x ${[1, 2, 3, 4, 5, 6, 7].map((n) => `${major}.${n}`).join(" ")}`;
		expect(line(cmd(3), cmd(2))).toBeNull();
	});
});

describe("what may be remembered", () => {
	const ask = (over: Partial<PermissionRequest> = {}): PermissionRequest => ({
		id: "p",
		sessionId: "s",
		tool: "bash",
		title: "t",
		patterns: ["make"],
		metadata: { command: "make  all" },
		always: [],
		class: "command",
		...over,
	});
	it("is a command", () => {
		expect(recordableCommand(ask())).toBe("make all");
		expect(recordableCommand(ask({ tool: "edit", metadata: { path: "a" } }))).toBeUndefined();
	});
	it.each([
		["a relay ask", ask({ metadata: { command: "make", relay: {} } })],
		["a secret key", ask({ secretKey: "TOKEN" })],
		["the secrets class", ask({ class: "secrets" })],
		["a secret file", ask({ metadata: { command: "cat .env" } })],
		["a long command", ask({ metadata: { command: "a".repeat(4001) } })],
	])("never %s", (_what, request) => {
		expect(recordableCommand(request)).toBeUndefined();
	});
});

it("the input prints the line in the trusted part, after the repeated one", () => {
	const text = inputText(SAMPLE_ASK, {
		userWords: "hi",
		targets: null,
		agentDid: null,
		modelPrompts: null,
		repeated: "REPEATED",
		approvals: "APPROVALS",
	});
	expect(text).toContain("REPEATED\n\nAPPROVALS\n\nWhat the user asked");
});
