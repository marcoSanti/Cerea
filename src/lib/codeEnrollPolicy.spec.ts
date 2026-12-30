import { describe, expect, it } from "vitest";
import {
	advancedChangedCount,
	defaultPolicyChoices,
	maxTerminalsProblem,
	policyFlagArgs,
	promisedPolicy,
	quoteShellArg,
	type EnrollPolicyChoices,
} from "./codeEnrollPolicy";
import { buildEnrollCommand } from "./codeEnrollCommand";

const choose = (over: Partial<EnrollPolicyChoices>): EnrollPolicyChoices => ({
	...defaultPolicyChoices(),
	...over,
});
// Every choice set starts from the dialog's own defaults, and the dialog now
// opens with the billing box ticked: the expected arrays below carry the
// engine, always named, then its --default-group (its default is pinned in "the dialog's defaults"
// and "billing to the console default").
const flags = (over: Partial<EnrollPolicyChoices>) => policyFlagArgs(choose(over));

describe("the dialog's defaults", () => {
	it("an untouched dialog names the engine and adds --default-group, the one default it deliberately does not share with enroll", () => {
		expect(policyFlagArgs(defaultPolicyChoices())).toEqual([
			"--engine",
			"opencode",
			"--default-group",
		]);
	});

	it("the default choices print the same command as naming opencode alone, byte for byte", () => {
		const base = {
			origin: "https://cerea.example.org/chat",
			issuer: "https://idp.example.org",
			gatewayOrigin: "https://gateway.example.org",
		};
		expect(buildEnrollCommand({ ...base, ...defaultPolicyChoices() })).toBe(
			buildEnrollCommand({ ...base, engine: "opencode" })
		);
	});

	it("the machine the defaults promise is the one a plain enroll writes", () => {
		expect(promisedPolicy(defaultPolicyChoices())).toEqual({
			workspaceRoots: [],
			allowFreeModels: false,
			fileDeny: [],
			noDefaultFileDeny: false,
			terminal: "allowed",
			maxTerminals: 8,
			commandShell: "allowed",
			agentTools: "allowed",
			projectConfig: "denied",
			backgroundSubagents: "allowed",
			opencodeBuiltinProviders: false,
			noVibeSearch: false,
		});
	});
});

describe("each control emits exactly its flag", () => {
	const cases: Array<[string, Partial<EnrollPolicyChoices>, string[]]> = [
		[
			"terminal off",
			{ allowTerminal: false },
			["--engine", "opencode", "--default-group", "--no-terminal"],
		],
		[
			"trust repos",
			{ allowProjectConfig: true },
			["--engine", "opencode", "--default-group", "--allow-project-config"],
		],
		[
			"command shell off",
			{ allowCommandShell: false },
			["--engine", "opencode", "--default-group", "--no-command-shell"],
		],
		[
			"background subagents off",
			{ allowBackgroundSubagents: false },
			["--engine", "opencode", "--default-group", "--no-background-subagents"],
		],
		[
			"no agent tools",
			{ noAgentTools: true },
			["--engine", "opencode", "--default-group", "--no-agent-tools"],
		],
		[
			"opencode provider",
			{ allowOpencodeProvider: true },
			["--engine", "opencode", "--default-group", "--allow-opencode-provider"],
		],
		[
			"Vibe's web search off",
			{ engine: "vibe", allowOpencodeProvider: true, noVibeSearch: true },
			["--engine", "vibe", "--default-group", "--allow-opencode-provider", "--no-vibe-search"],
		],
		[
			"web search off without Vibe's own providers",
			{ engine: "vibe", noVibeSearch: true },
			["--engine", "vibe", "--default-group"],
		],
		[
			"web search off on opencode",
			{ allowOpencodeProvider: true, noVibeSearch: true },
			["--engine", "opencode", "--default-group", "--allow-opencode-provider"],
		],
		[
			"no default file deny",
			{ noDefaultFileDeny: true },
			["--engine", "opencode", "--default-group", "--no-default-file-deny"],
		],
		[
			"a workspace root",
			{ workspaceRoots: ["/srv/work"] },
			["--engine", "opencode", "--default-group", "--workspace-root", "'/srv/work'"],
		],
		[
			"a file deny glob",
			{ fileDeny: ["*.secret"] },
			["--engine", "opencode", "--default-group", "--file-deny", "'*.secret'"],
		],
		[
			"bill to the console default",
			{ billToDefault: true },
			["--engine", "opencode", "--default-group"],
		],
	];
	for (const [label, over, expected] of cases) {
		it(`${label}`, () => {
			expect(flags(over)).toEqual(expected);
		});
	}

	it("max terminals: a number only with terminals on, only when not 8", () => {
		expect(flags({ allowTerminal: true, maxTerminals: 3 })).toEqual([
			"--engine",
			"opencode",
			"--default-group",
			"--max-terminals",
			"3",
		]);
		expect(flags({ allowTerminal: true, maxTerminals: 8 })).toEqual([
			"--engine",
			"opencode",
			"--default-group",
		]);
		// A number left behind in a hidden field is not a flag.
		expect(flags({ allowTerminal: false, maxTerminals: 3 })).toEqual([
			"--engine",
			"opencode",
			"--default-group",
			"--no-terminal",
		]);
	});

	it("max terminals: an unusable number emits nothing rather than a refused enroll", () => {
		for (const bad of [0, -1, 2.5, Number.NaN]) {
			expect(flags({ allowTerminal: true, maxTerminals: bad })).toEqual([
				"--engine",
				"opencode",
				"--default-group",
			]);
			expect(maxTerminalsProblem(bad)).not.toBeNull();
		}
		expect(maxTerminalsProblem(1)).toBeNull();
	});

	it("repeatable lists emit one flag per entry, in order, skipping blanks", () => {
		expect(flags({ workspaceRoots: ["/a", "  ", "/b"], fileDeny: ["", "x*", "y"] })).toEqual([
			"--engine",
			"opencode",
			"--default-group",
			"--workspace-root",
			"'/a'",
			"--workspace-root",
			"'/b'",
			"--file-deny",
			"'x*'",
			"--file-deny",
			"'y'",
		]);
	});

	it("never emits --allow-auto-accept, whatever else is set", () => {
		const everything = choose({
			allowTerminal: true,
			allowProjectConfig: true,
			allowCommandShell: true,
			allowBackgroundSubagents: true,
			noAgentTools: true,
			allowOpencodeProvider: true,
			noDefaultFileDeny: true,
			workspaceRoots: ["/a"],
			fileDeny: ["x"],
			billToDefault: true,
		});
		expect(policyFlagArgs(everything).join(" ")).not.toContain("auto-accept");
	});
});

describe("files have no setting", () => {
	it("the command never carries a file flag, and the promised policy names none", () => {
		const all = policyFlagArgs(choose({ noDefaultFileDeny: true, fileDeny: ["x"] })).join(" ");
		expect(all).not.toMatch(/--no-files|--no-file-write|--allow-file-write/);
		expect(promisedPolicy(defaultPolicyChoices())).not.toHaveProperty("files");
		expect(promisedPolicy(defaultPolicyChoices())).not.toHaveProperty("fileWrite");
	});
});

describe("billing to the console default", () => {
	it("the dialog's default: the generated command carries --default-group, never --group beside it", () => {
		// Element equality, not substring: a future group picker must not
		// print the two ways of naming billing together (enroll refuses the
		// pair) -- and "--default-group" itself is not "--group", so the
		// string check below means what it says.
		const args = policyFlagArgs(defaultPolicyChoices());
		expect(args).toContain("--default-group");
		expect(args).not.toContain("--group");
		expect(
			buildEnrollCommand({
				origin: "https://cerea.example.org/chat",
				issuer: "https://idp.example.org",
				gatewayOrigin: "https://gateway.example.org",
			})
		).toContain("--default-group");
	});

	it("never next to --group: the two ways of naming billing contradict each other", () => {
		// The dialog has no group picker today, so this pins the shape rather
		// than a live bug: whichever control grows one, the two flags must
		// never print together (enroll refuses the pair). Element equality,
		// not substring: "--default-group" contains "--group".
		const everything = choose({
			billToDefault: true,
			allowTerminal: false,
			workspaceRoots: ["/a"],
		});
		expect(policyFlagArgs(everything)).toContain("--default-group");
		expect(policyFlagArgs(everything)).not.toContain("--group");
	});

	it("counts in the Advanced badge, when unticked: ticked is the dialog's own default", () => {
		expect(advancedChangedCount(choose({ billToDefault: false }))).toBe(1);
		expect(advancedChangedCount(choose({ billToDefault: true }))).toBe(0);
	});
});

describe("no machine limits (ADR 0109)", () => {
	it("the dialog prints no --limit and no old alias flag, whatever else is chosen", () => {
		const all = policyFlagArgs(
			choose({ allowTerminal: false, allowProjectConfig: true, noAgentTools: true })
		).join(" ");
		expect(all).not.toContain("--limit");
		expect(all).not.toContain("permission-");
	});

	it("the promised policy names no limits", () => {
		expect(promisedPolicy(defaultPolicyChoices())).not.toHaveProperty("limits");
	});
});

describe("quoting", () => {
	it("a path with spaces reaches enroll as one argument", () => {
		expect(flags({ workspaceRoots: ["/home/me/my projects"] })).toEqual([
			"--engine",
			"opencode",
			"--default-group",
			"--workspace-root",
			"'/home/me/my projects'",
		]);
	});

	it("a glob is quoted so the shell cannot expand it", () => {
		expect(flags({ fileDeny: ["*.pem", "config/prod?.yml", "[a-z]*"] })).toEqual([
			"--engine",
			"opencode",
			"--default-group",
			"--file-deny",
			"'*.pem'",
			"--file-deny",
			"'config/prod?.yml'",
			"--file-deny",
			"'[a-z]*'",
		]);
	});

	it("an embedded single quote, a dollar and a backtick stay inert", () => {
		expect(quoteShellArg("it's")).toBe(`'it'"'"'s'`);
		expect(flags({ workspaceRoots: ["/a/$(rm -rf ~)/`x`"] })).toEqual([
			"--engine",
			"opencode",
			"--default-group",
			"--workspace-root",
			"'/a/$(rm -rf ~)/`x`'",
		]);
	});

	it("quotes inside the whole printed command too, spaces and all", () => {
		const command = buildEnrollCommand({
			origin: "https://cerea.example.org",
			issuer: "https://idp.example.org",
			gatewayOrigin: "https://gateway.example.org",
			...choose({ workspaceRoots: ["/home/me/my projects"], fileDeny: ["*.secret"] }),
		});
		expect(command).toContain(
			"  --workspace-root '/home/me/my projects' \\\n  --file-deny '*.secret'"
		);
	});

	it("trims stray spaces around a typed value, not inside it", () => {
		expect(flags({ workspaceRoots: ["  /a b  "] })).toEqual([
			"--engine",
			"opencode",
			"--default-group",
			"--workspace-root",
			"'/a b'",
		]);
	});
});

describe("the Advanced summary's count", () => {
	it("counts what differs among the Advanced controls, not the common ones", () => {
		expect(advancedChangedCount(defaultPolicyChoices())).toBe(0);
		expect(advancedChangedCount(choose({ allowTerminal: true, allowProjectConfig: true }))).toBe(0);
		expect(
			advancedChangedCount(
				choose({ allowCommandShell: false, workspaceRoots: ["/a", "/b"], noDefaultFileDeny: true })
			)
		).toBe(3);
		expect(advancedChangedCount(choose({}))).toBe(0);
		// Terminals, the command shell and background subagents count when turned off.
		expect(
			advancedChangedCount(
				choose({ allowTerminal: false, allowCommandShell: false, allowBackgroundSubagents: false })
			)
		).toBe(3);
	});

	it("a blank list entry does not count", () => {
		expect(advancedChangedCount(choose({ workspaceRoots: [" "], fileDeny: [""] }))).toBe(0);
	});
});

describe("the promised policy.json", () => {
	it("follows every flag the dialog can print", () => {
		const promised = promisedPolicy(
			choose({
				allowTerminal: true,
				maxTerminals: 3,
				allowProjectConfig: true,
				allowCommandShell: true,
				allowBackgroundSubagents: true,
				noAgentTools: true,
				allowOpencodeProvider: true,
				workspaceRoots: ["/a b"],
				fileDeny: ["*.x"],
				noDefaultFileDeny: true,
			})
		);
		expect(promised).toEqual({
			workspaceRoots: ["/a b"],
			allowFreeModels: false,
			fileDeny: ["*.x"],
			noDefaultFileDeny: true,
			terminal: "allowed",
			maxTerminals: 3,
			commandShell: "allowed",
			agentTools: "denied",
			projectConfig: "allowed",
			backgroundSubagents: "allowed",
			opencodeBuiltinProviders: true,
			noVibeSearch: false,
		});
	});
});
