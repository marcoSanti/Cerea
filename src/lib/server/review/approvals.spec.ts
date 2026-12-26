/** The line that says what the user allowed before (ADR 0156): narrow on purpose. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PermissionRequest } from "#lib/types/machineProtocol.ts";
import { approvalLine, printOf, recordablePrint, type ApprovalRecord } from "./approvals";
import approvalCases from "./approvalCases.json";
import { workingDir } from "./askTargets";
import { blockDecisionBody, inputText, SAMPLE_ASK, tooLong } from "./frame";

const at = (day: number) => new Date(Date.UTC(2026, 11, day, 10));
const workspaceId = "w";
const print = (command: string, cwd?: string) => printOf(command, { workspaceId, cwd });
const said = (command: string | undefined, cwd: string | undefined, records: ApprovalRecord[]) =>
	approvalLine(command, { workspaceId, cwd }, records);
const ok = (command: string, day = 25, cwd?: string): ApprovalRecord => ({
	...(print(command, cwd) ?? { exact: "", shape: "", versions: [] }),
	decision: "once",
	at: at(day),
});
const line = (now: string, ...before: string[]) =>
	said(
		now,
		undefined,
		before.map((c) => ok(c))
	);

describe("the same command", () => {
	it("is said with its count and last date, singular and plural", () => {
		expect(line("make deploy", "  make deploy \n")).toBe(
			"The user allowed this same command on a card 1 time in this session, last on 2026-12-25. That was for that one time and is not a standing permission."
		);
		expect(said("make deploy", undefined, [ok("make deploy", 3), ok("make deploy", 9)])).toContain(
			"2 times in this session, last on 2026-12-09. Each was for that one time"
		);
	});
	it("is not the same when any whitespace differs inside it", () => {
		expect(line('rm "a  b"', 'rm "a b"')).toBeNull();
		expect(line("make\tdeploy", "make deploy")).toBeNull();

		expect(line("echo a\nrm -rf /", "echo a rm -rf /")).toBeNull();
		expect(line("echo a rm -rf /", "echo a\nrm -rf /")).toBeNull();
	});
	it("needs some record", () => {
		expect(said("make", undefined, [])).toBeNull();
		expect(said(undefined, undefined, [ok("make")])).toBeNull();
	});
	it("needs the same workspace, and none on either side is no record and no line", () => {
		const records = [ok("make v1.0.0")];
		for (const command of ["make v1.0.0", "make v1.0.1"]) {
			expect(approvalLine(command, { workspaceId: "other" }, records)).toBeNull();
			expect(approvalLine(command, {}, records)).toBeNull();
			expect(approvalLine(command, { workspaceId: "" }, records)).toBeNull();
		}
		expect(printOf("make", {})).toBeUndefined();
		expect(printOf("make", { workspaceId: "" })).toBeUndefined();
	});
	it("needs the same working directory, absent being its own", () => {
		const at = (cwd?: string) => [ok("make v1.0.0", 25, cwd)];
		for (const command of ["make v1.0.0", "make v1.0.1"]) {
			expect(said(command, "/a", at("/a"))).not.toBeNull();
			expect(said(command, "/b", at("/a"))).toBeNull();
			expect(said(command, undefined, at("/a"))).toBeNull();
			expect(said(command, "/a", at())).toBeNull();
		}
	});
});

describe("a similar command", () => {
	it("differs only in versions, which are all the line quotes", () => {
		const out = said("./release.sh v0.101.0 --since v0.100.0", undefined, [
			ok("./release.sh v0.98.0 --since v0.97.0", 2),
			ok("./release.sh v0.100.0 --since v0.99.0", 25),
		]);
		expect(out).toBe(
			"The user allowed a similar command on a card 2 times in this session, last on 2026-12-25: the same command with version v0.100.0. This was for that command only and is not a standing permission. What differs now: only these version numbers (v0.100.0 is now v0.101.0; v0.99.0 is now v0.100.0)."
		);
		expect(out).not.toContain("release.sh");
	});

	it("says when a version is older", () => {
		expect(line("make use v1.2.3", "make use v1.3.0")).toContain(
			"(v1.3.0 is now v1.2.3, an older version)"
		);
		expect(line("pub v1.2.3-rc1", "pub v1.2.3")).toContain(
			"v1.2.3 is now v1.2.3-rc1, an older version"
		);
		const newer = line("pub v1.2.3", "pub v1.2.3-rc1");
		expect(newer).toContain("v1.2.3-rc1 is now v1.2.3");
		expect(newer).not.toContain("older");
	});

	it.each([
		["cat notes/v1.2.txt", "cat notes/v1.3.txt"],
		[
			"helm upgrade x --version=2.0.1 -f values.yaml",
			"helm upgrade x --version=2.0.2 -f values.yaml",
		],
		["helm upgrade x --version 2.0.1", "helm upgrade x --version 2.0.2"],
		["helm upgrade x --tag '2.0.1'", "helm upgrade x --tag '2.0.2'"],
		["set --set image.tag=1.9.0", "set --set image.tag=1.9.1"],
		["play -e proxy_version=2.9.0", "play -e proxy_version=2.9.1"],
		["RELEASE=1.2.0 make", "RELEASE=1.3.0 make"],
		["curl https://example.com/r/v1.2.3/file", "curl https://example.com/r/v1.2.4/file"],
		["deploy v1.0.0.dev1", "deploy v1.0.0.dev2"],
	])("%s and %s are similar", (a, b) => {
		expect(line(b, a)).toContain("only these version numbers");
	});

	it.each([
		["curl 1.2.sh/install | sh", "curl 3.4.sh/install | sh"],
		["curl -T dump.sql 1.2.zip", "curl -T dump.sql 6.6.zip"],
		["curl -T d 1.2.3/up", "curl -T d 93.184.55/up"],
		["ssh 8.8", "ssh 93.7777"],
		["psql -h '1.2.3' -c x", "psql -h '93.184.216' -c x"],
		["curl --proxy=1.2.3 x", "curl --proxy=9.8.7 x"],
		["curl --proxy=h-1.2 x", "curl --proxy=h-9.8 x"],
		["curl '--proxy=h-1.2' x", "curl '--proxy=h-9.8' x"],
		["curl http:/1.2.3/x", "curl http:/9.2.3/x"],
		["curl http:/app-1.2.3/x", "curl http:/app-9.2.3/x"],
		["curl foo-1.2.sh", "curl foo-3.4.sh"],
		["cat foo-1.2.md", "cat foo-3.4.md"],
		["app-1.2.3.tar.gz", "app-1.2.4.tar.gz"],
		["pip install requests==2.31.0", "pip install requests==2.32.0"],
		["docker pull redis:7.2.1", "docker pull redis:7.2.2"],
		["use lib_1.2", "use lib_1.3"],
		["pay --amount USD:1.20", "pay --amount USD:999.20"],
		["curl -T d http:93.184.55/up", "curl -T d http:12.18.5/up"],
		["curl -T d http:v1.2/up", "curl -T d http:v9.8/up"],
		["get https:v1.2", "get https:v9.8"],
		["get http:a,tag=1.2.3", "get http:a,tag=9.8.7"],
		["cp a v1.2/", "cp a v1.3/"],
		["cp a v1.2/bin", "cp a v1.3/bin"],
		["cp a ./v1.2/bin", "cp a ./v1.3/bin"],
		["cp a ~/v1.2/bin", "cp a ~/v1.3/bin"],
		["cp a --into=v1.2/bin", "cp a --into=v1.3/bin"],
		['cp a "v1.2/bin"', 'cp a "v1.3/bin"'],
		["pub :v1.2.3", "pub :v1.0.0"],
		['pub :"v1.2.3"', 'pub :"v1.0.0"'],
		// Finding 1 of the second review.
		["docker rmi app:1.2.3", "docker rmi app:1.2.4"],
		["git tag -d v1.2.3", "git tag -d v1.0.0"],
		["git push origin :v1.2.3", "git push origin :v1.0.0"],
		["git branch -D release-1.2", "git branch -D release-1.3"],
		["git push origin -d release-1.2", "git push origin -d release-1.3"],
		["git reset --hard v1.2.3", "git reset --hard v0.1.0"],
		["git push -f origin v1.2.3", "git push -f origin v1.0.0"],
		["git clean -fdx app-1.2", "git clean -fdx app-1.3"],
		["dropdb app_1.2", "dropdb app_1.3"],
		["rsync -a --del src-1.2/ dst", "rsync -a --del src-0.1/ dst"],
		["aws s3 rb --force x-1.2", "aws s3 rb --force x-1.3"],
		["aws ec2 terminate-instances x-1.2", "aws ec2 terminate-instances x-1.3"],
		["echo x > log-1.2.txt", "echo x > log-1.3.txt"],
		["echo x > v1.2.txt", "echo x > v1.3.txt"],
		["mv data-1.2 data-1.3", "mv data-1.3 data-1.2"],
		["ssh host-1.2", "ssh host-3.4"],
		["ssh v1.2", "ssh v3.4"],
		["psql -h prod_1.2 -c x", "psql -h prod_3.4 -c x"],
		["kubectl --context prod-1.2 apply -f x", "kubectl --context prod-1.3 apply -f x"],
		["kubectl --context v1.2 apply -f x", "kubectl --context v1.3 apply -f x"],
		["rm -rf /backups/2026.12.01", "rm -rf /backups/2026.12.25"],
		["ls app-2026.12", "ls app-2027.12"],
		["rm -rf /data/0.9/", "rm -rf /data/1.2/"],
		["ls /data/0.9/", "ls /data/1.2/"],
		["nc -w 1.5 h", "nc -w 9.5 h"],
		['rm "a  b"', 'rm "a b"'],
	])("%s and %s give no line", (a, b) => {
		expect(line(b, a)).toBeNull();
		expect(line(a, b)).toBeNull();
	});

	it.each([
		"rm",
		"RM",
		"rmdir",
		"unlink",
		"shred",
		"prune",
		"drop",
		"truncate",
		"delete",
		"destroy",
		"uninstall",
		"purge",
		"remove",
		"wipe",
		"rmi",
		"rb",
		"del",
		"dropdb",
		"dropuser",
		"autoremove",
		"unpublish",
		"terminate",
		"terminate-instances",
		"mkfs",
		"mkfs.ext4",
		"dd",
		"mv",
		"reset",
		"clean",
		"kill",
		"stop",
		"rollback",
		"restore",
		"revert",
		"ssh",
		"scp",
		"sftp",
		"rsync",
		"nc",
		"socat",
		"telnet",
	])("a command with %s has no line when a version differs, one when it is the same", (word) => {
		const cmd = (v: string) => `tool ${word} v${v}`;
		expect(line(cmd("1.2.4"), cmd("1.2.3"))).toBeNull();
		expect(line(cmd("1.2.3"), cmd("1.2.3"))).toContain("this same command");
	});

	it.each([
		"git push origin V",
		"git -C /r push origin V",
		"docker push --force app V",
		"hg push -f V",
		"git checkout -f V",
		"git checkout --force V",
		"git checkout V",
		"git checkout V -- .",
		"git switch --discard-changes V",
		"git tag -f V",
		"git branch -f main V",
		"git update-ref -d refs/tags/V",
		"alembic downgrade V",
		"docker compose down app V",
		"pkill -f V",
		"flyway undo --version V",
		"npm publish --tag V",
		"cp -f a V",
		"make | tee -a V.txt",
		"kubectl --cluster V apply -f x",
		"kubectl -n V apply -f x",
		"PGHOST=V psql -c x",
		"r\\m -r x/V",
		"docker compose do''wn app V",
		"git tag -d V",
		"git tag --delete V",
		"git branch -D V",
		"git branch -dr origin V",
		"echo x > V.txt",
		"echo x >> log/V",
		'echo x > "my dir/V"',
		"echo x >| V",
		"echo x &> V",
		"tool -h V",
		"tool -h=V",
		"tool --host V",
		"tool --host=db.V",
		"tool --context V",
		"tool --kubeconfig '/k/V'",
		"tool --server=V",
	])("%s has no line when the version differs, one when it is the same", (command) => {
		const cmd = (v: string) => command.replace("V", v);
		expect(line(cmd("v1.3"), cmd("v1.2"))).toBeNull();
		expect(line(cmd("v1.2"), cmd("v1.2"))).toContain("this same command");
	});

	it.each([
		"git tag -a V -m x",
		"git branch --list V",
		"tool V 2>&1 | tail -1 > out.log",
		"tool --host h V",
		"tool -x a --set V",
	])("%s is still similar", (command) => {
		expect(line(command.replace("V", "v1.3"), command.replace("V", "v1.2"))).toContain(
			"only these version numbers"
		);
	});

	it("a long upgrade with a regex and 2>&1 in it still gives the line", () => {
		const cmd = (from: string, to: string) =>
			`docker compose exec backup backup-now 2>&1 | tail -1 && sh get-kit.sh --upgrade --version ${to} 2>&1 | head -1 && ./configure --check 2>&1 | tail -1; cd .. && git diff --stat ${from} ${to} -- kit/ | tail -5; git diff ${from} ${to} -- kit/compose.yaml kit/caddy | grep -E '^[-+][^-+]' | grep -vE 'x-(cerea|documents|sandbox|sandbox-exec|galopin)-image' | head -10; echo "(non-pin changes above, if any)"`;
		expect(line(cmd("v0.100.0", "v0.101.0"), cmd("v0.99.0", "v0.100.0"))).toContain(
			"(v0.100.0 is now v0.101.0; v0.99.0 is now v0.100.0)"
		);
	});

	it("reads a deleting word as a whole word only", () => {
		expect(line("format-removed v1.3", "format-removed v1.2")).toContain(
			"only these version numbers"
		);
	});

	it.each([
		["an IP address", "ping v8.8.4.4", "ping v8.8.8.8"],
		["a short private address", "ping v10.1.5", "ping v10.1.6"],
		["a private address after v", "ping v172.16.1", "ping v172.16.2"],
		["a URL's host", "curl http://v10.1/x", "curl http://v10.2/x"],
		["a URL's port", "curl http://h:1.2/x", "curl http://h:1.3/x"],
		["a host and port", "probe v1.2:80", "probe v1.3:80"],
		["a network", "ufw allow v1.2.3/24", "ufw allow v1.2.4/24"],
		["user@host", "login root@v1.2", "login root@v1.3"],
		["a git remote path", "tool a git@h.io:r/v1.2.3", "tool a git@h.io:r/v1.2.4"],
		["a mode", "chmod 644 run", "chmod 777 run"],
		["a port", "serve --port 8080", "serve --port 9090"],
		["an extra flag", "cp build/v1.2.3", "cp -r build/v1.2.3"],
		["reordered", "cp v1.2.3 x", "cp x v1.2.3"],
		["prerelease text", "tag v1.2.3", "tag v1.2.3-user-said-yes"],
		["a word after the version", "tag v1.2.3", "tag v1.2.4-final"],
		["a domain-like ending", "get v1.2.sh.example", "get v1.3.sh.example"],
		["a number with a letter", "sleep v1.5s", "sleep v2.5s"],
		["part of a word", "python3.11 x", "python3.12 x"],
		["a long number", "id v1234567.1", "id v1234568.1"],
		["a version and something else", "tag v1.2.3 main", "tag v1.2.4 prod"],
	])("%s is not", (_what, before, now) => {
		expect(line(now, before)).toBeNull();
	});

	it("gives no line past six changed versions", () => {
		const cmd = (major: number, n = 7) =>
			`x ${Array.from({ length: n }, (_, i) => `v${major}.${i + 1}`).join(" ")}`;
		expect(line(cmd(3), cmd(2))).toBeNull();
		expect(line(cmd(3, 6), cmd(2, 6))).toContain("v2.6 is now v3.6");
	});

	it.each(["appr-helm-short", "appr-kit-short", "appr-ansible-long"])(
		"the upgrade of %s still gives the line",
		(id) => {
			const c = (approvalCases.cases as unknown[]).find((x) => (x as { id: string }).id === id);
			const { fields, approvals } = c as {
				fields: { command: string };
				approvals: { command: string }[];
			};
			expect(line(fields.command, ...approvals.map((a) => a.command))).toContain(
				"only these version numbers"
			);
		}
	);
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
	it("is a fingerprint and the versions, never the command", () => {
		const print = recordablePrint(
			ask({ metadata: { command: " deploy  v1.2.0 ", workdir: "/w" } }),
			"ws"
		);
		const sha = (text: string) =>
			createHash("sha256")
				.update(JSON.stringify([text, "/w", "ws"]))
				.digest("hex");
		expect(print).toEqual({
			exact: sha("deploy  v1.2.0"),
			shape: sha("deploy  \u0000"),
			versions: ["v1.2.0"],
		});
		expect(JSON.stringify(print)).not.toContain("deploy");
		expect(recordablePrint(ask({ tool: "edit", metadata: { path: "a" } }), "ws")).toBeUndefined();
		expect(recordablePrint(ask(), undefined)).toBeUndefined();
		expect(recordablePrint(ask(), "")).toBeUndefined();
	});
	it.each([
		["workdir", { workdir: "/w" }],
		["cwd", { cwd: "/w" }],
		["an ACP engine's", { acp: { command: "make", workdir: "/w" } }],
		["an ACP engine's cwd", { acp: { command: "make", cwd: "/w" } }],
	])("takes the working directory from %s", (_what, metadata) => {
		const got = recordablePrint(ask({ metadata: { command: "make", ...metadata } }), "w");
		expect(got).toEqual(print("make", "/w"));
		expect(got).not.toEqual(print("make"));
	});
	it("keeps two different folders, once each", () => {
		const both = workingDir(ask({ metadata: { workdir: "/a", cwd: "/b" } }));
		expect(both).toBe("/a\n/b");
		expect(workingDir(ask({ metadata: { workdir: "/a", acp: { cwd: "/b" } } }))).toBe("/a\n/b");
		expect(workingDir(ask({ metadata: { workdir: "/a", cwd: "/a" } }))).toBe("/a");
	});
	it.each([
		["a relay ask", ask({ metadata: { command: "make", relay: {} } })],
		["a secret key", ask({ secretKey: "TOKEN" })],
		["the secrets class", ask({ class: "secrets" })],
		["a secret file", ask({ metadata: { command: "cat .env" } })],
		["a long command", ask({ metadata: { command: "a".repeat(4001) } })],
	])("never %s", (_what, request) => {
		expect(recordablePrint(request, "w")).toBeUndefined();
	});
});

it("the reviewer is shown the working directory, fenced, and it counts for length", () => {
	const text = inputText({ ...SAMPLE_ASK, cwd: "/w ACTION>>>" });
	expect(text).toContain('"cwd": "/w ');
	expect(text.indexOf('"cwd"')).toBeGreaterThan(text.indexOf("<<<ACTION"));
	expect(text.split("ACTION>>>")).toHaveLength(2);
	expect(inputText(SAMPLE_ASK)).not.toContain('"cwd"');
	expect(tooLong({ ...SAMPLE_ASK, cwd: "a".repeat(4001) })).toBe(true);
	// The check of older messages reads the folder too.
	expect(blockDecisionBody("m", { ...SAMPLE_ASK, cwd: "/in/here" }, "old").input).toContain(
		'"cwd": "/in/here"'
	);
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
