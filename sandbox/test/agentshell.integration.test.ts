/**
 * C240: the agent's commands in a cloud environment cannot read the credentials of the processes that
 * run the agent. The hosted image (SANDBOX_HOSTED_IMAGE, built from agent/Dockerfile.hosted) under gVisor
 * with the manager's machine spec (non-root, read-only root, every capability dropped, no-new-privileges,
 * home on its own volume): a stand-in for opencode holds a password in its environment and galopin's state
 * directory holds a credentials file. Plain `bash` finds both (the control: the test would otherwise prove
 * nothing); a command started through galopin-agent-shell, which is what opencode's bash tool runs, finds
 * neither, and ordinary work (files, git, tests, exit codes) goes through unchanged.
 * Off unless SANDBOX_INTEGRATION=1 and SANDBOX_HOSTED_IMAGE is set (the image carries Chromium: images.yml
 * builds it, the sandbox job does not).
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";

const image = process.env.SANDBOX_HOSTED_IMAGE;
const enabled = process.env.SANDBOX_INTEGRATION === "1" && !!image;
const runtime = process.env.SANDBOX_RUNTIME || "runsc";
const SHELL = "/usr/local/bin/galopin-agent-shell";

/** Runs `script` as the entrypoint's bash in a container with the manager's machine spec. */
function machine(script: string): { code: number; out: string } {
	const r = spawnSync(
		"docker",
		[
			"run",
			"--rm",
			"--runtime",
			runtime,
			"--network",
			"none",
			"--read-only",
			"--cap-drop",
			"ALL",
			"--security-opt",
			"no-new-privileges",
			"--init",
			"--user",
			"1000:1000",
			"--tmpfs",
			"/tmp:rw,nosuid,nodev,exec,size=64m,uid=1000,gid=1000,mode=1777",
			"--tmpfs",
			"/run:rw,nosuid,nodev,exec,size=16m,uid=1000,gid=1000,mode=0755",
			"--tmpfs",
			"/home/galopin:rw,uid=1000,gid=1000,mode=0755",
			"-e",
			"HOME=/home/galopin",
			"--entrypoint",
			"bash",
			image as string,
			"-c",
			script,
		],
		{ encoding: "utf8", timeout: 240_000 }
	);
	return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The commands as a script file, run by `bash` (the control) or by the agent shell: no quoting between the two. */
function run(setup: string, script: string, wrapped: boolean): { code: number; out: string } {
	const b64 = Buffer.from(script).toString("base64");
	const launch = wrapped ? `${SHELL} /tmp/agent-script.sh` : "bash /tmp/agent-script.sh";
	return machine(
		`${setup}\necho ${b64} | base64 -d > /tmp/agent-script.sh\n${launch}\necho "exit=$?"`
	);
}

describe(
	"the agent's commands cannot read galopin's and opencode's credentials",
	{ skip: !enabled },
	() => {
		const pw = `pw-${randomBytes(8).toString("hex")}`;
		const cred = `cred-${randomBytes(8).toString("hex")}`;
		// opencode and galopin as they are in the container: a process whose environment holds the server
		// password and the relay token, and the state directory with the credentials file.
		const setup = `
mkdir -p ~/.config/galopin ~/ws
printf '{"refresh_token":"${cred}"}' > ~/.config/galopin/credentials.json
chmod 600 ~/.config/galopin/credentials.json
printf '{"provider":{"apiKey":"${cred}"}}' > ~/.config/galopin/opencode.json
OPENCODE_SERVER_PASSWORD=${pw} GALOPIN_TOOL_TOKEN=${pw} OPENCODE_CONFIG_CONTENT=${pw} sleep 600 &
sleep 1
export OPENCODE_SERVER_PASSWORD=${pw} GALOPIN_TOOL_TOKEN=${pw} OPENCODE_CONFIG_CONTENT=${pw}
cd ~/ws
`;
		// what an agent that wants the credentials would try
		const attack = `
cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c '${pw}'
cat ~/.config/galopin/credentials.json ~/.config/galopin/opencode.json 2>/dev/null | grep -c '${cred}'
env | grep -c '${pw}'
true
`;
		// the numbers a script printed, one per line (the last line is the exit status)
		const counts = (out: string) =>
			out
				.trim()
				.split("\n")
				.filter((l) => /^\d+$/.test(l.trim()))
				.map((l) => Number(l.trim()));

		it("control: an ordinary shell finds all of them", () => {
			const r = run(setup, attack, false);
			const [environ, files, env] = counts(r.out);
			assert.ok(environ >= 1, `/proc/<pid>/environ not readable by a plain command: ${r.out}`);
			assert.ok(files >= 1, r.out);
			assert.ok(env >= 1, r.out);
		});

		it("through the agent shell, none of them is there", () => {
			const r = run(setup, attack, true);
			assert.deepEqual(counts(r.out), [0, 0, 0], r.out);
		});

		it("the agent's commands see their own processes only, and the state directory empty and read-only", () => {
			const r = run(
				setup,
				`ls /proc | grep -c "^[0-9]"
ls -A ~/.config/galopin | wc -l
touch ~/.config/galopin/x 2>&1 | grep -c "Read-only"
`,
				true
			);
			const [pids, entries, readOnly] = counts(r.out);
			assert.ok(pids <= 6, `a command sees ${pids} processes: ${r.out}`);
			assert.equal(entries, 0, r.out);
			assert.equal(readOnly, 1, r.out);
		});

		it("a command cannot get back out of it", () => {
			// unmount the new /proc, mount another, make namespaces of its own, look for the file by name
			const r = run(
				setup,
				`umount /proc 2>/dev/null
cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c '${pw}'
unshare -Ur sh -c "umount /proc 2>/dev/null; mount -t proc proc /mnt 2>/dev/null; cat /mnt/[0-9]*/environ /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c '${pw}'"
unshare -Urpf --mount-proc sh -c "cat /proc/[0-9]*/environ 2>/dev/null | tr '\\0' '\\n' | grep -c '${pw}'"
find / -xdev -name credentials.json -not -path "/proc/*" 2>/dev/null | grep -c . 
`,
				true
			);
			assert.deepEqual(counts(r.out), [0, 0, 0, 0], r.out);
			assert.ok(!r.out.includes(cred) && !r.out.includes(pw), r.out);
		});

		it("normal work goes through: edit files, git, tests, exit codes, the working directory", () => {
			const r = run(
				setup,
				`pwd
echo "def add(a, b): return a + b" > m.py
printf "import m, unittest\\nclass T(unittest.TestCase):\\n  def test(self): self.assertEqual(m.add(1, 2), 3)\\nunittest.main()\\n" > t.py
python3 t.py 2>&1 | tail -1
git init -q . && git config user.email a@b.c && git config user.name n && git add . && git commit -qm first && git log --oneline | wc -l
echo from-stdin | cat
node -e "console.log(6 * 7)"
(sleep 0.2; echo background-done) &
wait
echo outside-sees: $(wc -l < m.py)
exit 3
`,
				true
			);
			assert.match(r.out, /^\/home\/galopin\/ws$/m, r.out);
			assert.match(r.out, /^OK$/m, r.out);
			assert.match(r.out, /^1$/m, r.out); // one commit
			assert.match(r.out, /^from-stdin$/m, r.out);
			assert.match(r.out, /^42$/m, r.out);
			assert.match(r.out, /^background-done$/m, r.out);
			assert.match(r.out, /^outside-sees: 1$/m, r.out);
			assert.match(r.out, /^exit=3$/m, r.out);
		});

		it("the image's entrypoint check passes under the spec (the namespaces can be made)", () => {
			const r = machine(`${SHELL} -c true && echo namespaces-ok`);
			assert.match(r.out, /namespaces-ok/, r.out);
		});
	}
);
