import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Galopin } from "../src/main/galopin.ts";
import { filesListArgs } from "../src/main/galopinArgs.ts";
import { parseFilesList } from "../src/main/files.ts";

describe("the folders galopin reports", () => {
	it("reads the list, with workspaces read-only and missing folders marked", () => {
		const out = JSON.stringify({
			folders: [
				{ path: "/home/u/Docs", write: true, missing: false, kind: "folder" },
				{ path: "/mnt/usb", write: false, missing: true, kind: "folder" },
				{ path: "/work/app", write: false, missing: false, kind: "workspace" },
				{ write: true },
			],
		});
		expect(parseFilesList(0, out)).toEqual({
			state: "ok",
			folders: [
				{ path: "/home/u/Docs", write: true, missing: false, kind: "folder" },
				{ path: "/mnt/usb", write: false, missing: true, kind: "folder" },
				{ path: "/work/app", write: false, missing: false, kind: "workspace" },
			],
		});
		expect(parseFilesList(0, '{"folders":[]}')).toEqual({ state: "ok", folders: [] });
	});

	it("says a galopin without the files commands needs updating, and keeps other failures apart", () => {
		expect(parseFilesList(1, 'unknown command "files"\n\nusage: galopin ...')).toEqual({
			state: "unsupported",
		});
		expect(parseFilesList(1, "files: cannot read the folder list\nmore")).toEqual({
			state: "error",
			message: "files: cannot read the folder list",
		});
		expect(parseFilesList(0, "not json").state).toBe("error");
		expect(parseFilesList(0, '{"nope":1}').state).toBe("error");
		expect(parseFilesList(null, "").state).toBe("error");
	});

	it("works through a galopin that has the commands, and one that does not (fakes)", async () => {
		const d = mkdtempSync(join(tmpdir(), "fakeg-"));
		const creds = join(d, "credentials.json");
		const fake = (name: string, body: string) => {
			const f = join(d, name);
			writeFileSync(f, `#!/bin/sh\n${body}\n`);
			chmodSync(f, 0o755);
			return f;
		};
		const newer = fake(
			"new",
			// echoes --creds so the test sees where it was put, and answers a list
			`if [ "$1 $2 $3" = "files list --creds" ] && [ "$4" = "${creds}" ] && [ "$5" = "--json" ]; then echo '{"folders":[{"path":"/d","write":false,"missing":false,"kind":"folder"}]}'; else echo "bad args: $*" >&2; exit 2; fi`
		);
		const older = fake(
			"old",
			`echo 'unknown command "files"' >&2; echo 'usage: galopin <command>' >&2; exit 2`
		);
		const ask = async (bin: string) => {
			const g = new Galopin(
				bin,
				() => {},
				process.env,
				() => {},
				creds
			);
			const r = await g.exec(filesListArgs(), { quiet: true });
			return parseFilesList(r.code, r.output);
		};
		expect(await ask(newer)).toEqual({
			state: "ok",
			folders: [{ path: "/d", write: false, missing: false, kind: "folder" }],
		});
		expect(await ask(older)).toEqual({ state: "unsupported" });
	});
});
