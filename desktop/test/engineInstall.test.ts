import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Galopin } from "../src/main/galopin.ts";

/**
 * A stand-in galopin that logs its command lines. `engine install` fails while `fail` exists and
 * hangs while `slow` exists; `run` stays up.
 */
function rig(creds?: object) {
	const dir = join(mkdtempSync(join(tmpdir(), "engine-")), "Application Support");
	mkdirSync(join(dir, "cfg"), { recursive: true });
	const log = join(dir, "calls.log");
	const bin = join(dir, "galopin");
	writeFileSync(
		bin,
		`#!/bin/sh
d=$(dirname "$0")
echo "$*" >> "$d/calls.log"
case "$1" in
engine)
	[ -f "$d/slow" ] && exec sleep 30
	[ -f "$d/fail" ] && { echo "error: uv said something first"; echo "error: no network"; exit 1; }
	exit 0
	;;
run) exec sleep 30 ;;
esac
`
	);
	chmodSync(bin, 0o755);
	const credsPath = join(dir, "cfg", "credentials.json");
	if (creds) writeFileSync(credsPath, JSON.stringify(creds));
	const lines: string[] = [];
	const galopin = new Galopin(
		bin,
		(l) => lines.push(l),
		process.env,
		() => {},
		credsPath
	);
	return {
		galopin,
		lines,
		set: (flag: "fail" | "slow") => writeFileSync(join(dir, flag), ""),
		calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
		creds: credsPath,
	};
}

const running: Galopin[] = [];
const track = <T extends { galopin: Galopin }>(r: T) => (running.push(r.galopin), r);
afterEach(async () => {
	await Promise.all(running.splice(0).map((g) => g.stop()));
});

async function until(ok: () => boolean) {
	for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
	expect(ok()).toBe(true);
}

const enroll = ["enroll", "--cerea", "https://c.example", "--engine", "vibe"];

describe("pairing with goose or Vibe", () => {
	it("installs the engine, then stops what runs, then enrols", async () => {
		const r = track(rig());
		let atStop: string[] = [];
		const out = await r.galopin.enroll(enroll, "vibe", async () => {
			atStop = r.calls();
		});
		expect(out).toEqual({ code: 0, output: "" });
		expect(atStop).toEqual(["engine install vibe"]);
		expect(r.calls()).toEqual([
			"engine install vibe",
			`enroll --creds ${r.creds} --cerea https://c.example --engine vibe`,
		]);
	});

	it("does not enrol when the install fails, and says why", async () => {
		const r = track(rig());
		r.set("fail");
		let stopped = false;
		const out = await r.galopin.enroll(enroll, "vibe", async () => {
			stopped = true;
		});
		expect(out.engineError).toBe("Vibe could not be installed: no network");
		expect(out.code).toBeNull();
		expect(stopped).toBe(false);
		expect(r.calls()).toEqual(["engine install vibe"]);
	});

	it("installs nothing for opencode", async () => {
		const r = track(rig());
		await r.galopin.enroll(["enroll"], "opencode");
		await r.galopin.enroll(["enroll"], undefined);
		expect(r.calls()).toEqual([`enroll --creds ${r.creds}`, `enroll --creds ${r.creds}`]);
	});
});

describe("starting a goose or Vibe pairing", () => {
	const paired = { engine: "goose" };

	it("installs first, without blocking, then runs", async () => {
		const r = track(rig(paired));
		r.galopin.start();
		expect(r.galopin.preparing).toBe(true);
		expect(r.galopin.busy).toBe(true);
		expect(r.galopin.running).toBe(false);
		r.galopin.start(); // a second caller while it installs
		await until(() => r.calls().length === 2);
		expect(r.calls()).toEqual(["engine install goose", `run --creds ${r.creds}`]);
		expect(r.galopin.preparing).toBe(false);
	});

	it("still runs when the install fails", async () => {
		const r = track(rig(paired));
		r.set("fail");
		r.galopin.start();
		await until(() => r.galopin.running);
		expect(r.lines).toContain("goose could not be installed: no network");
	});

	it("runs nothing when stopped while installing", async () => {
		const r = track(rig(paired));
		r.set("slow");
		r.galopin.start();
		await until(() => r.calls().length === 1);
		await r.galopin.stop();
		await new Promise((done) => setTimeout(done, 200));
		expect(r.calls()).toEqual(["engine install goose"]);
		expect(r.galopin.busy).toBe(false);
		expect(r.galopin.running).toBe(false);
	});

	it("runs at once for opencode and for connectors only", () => {
		for (const creds of [{}, { engine: "vibe", mode: "connectors" }]) {
			const r = track(rig(creds));
			r.galopin.start();
			expect(r.galopin.running).toBe(true);
			expect(r.galopin.preparing).toBe(false);
		}
	});
});
