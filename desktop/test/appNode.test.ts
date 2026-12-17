import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAppNode } from "../src/main/appNode";
import { Galopin } from "../src/main/galopin";

/** A galopin that prints the PATH it was started with. */
function printingGalopin(): Galopin {
	const dir = mkdtempSync(join(tmpdir(), "appnode-"));
	const bin = join(dir, "galopin");
	writeFileSync(bin, '#!/bin/sh\necho "PATH=$PATH"\necho "NODE=$GALOPIN_NODE_DIR"\n');
	chmodSync(bin, 0o755);
	return new Galopin(bin, () => {}, { PATH: "/usr/bin:/bin" });
}

describe("the app's own Node on every galopin", () => {
	const node = { binDir: "/app/node/bin", version: "22.0.0" };

	it("is first on PATH for a galopin made without the browser being set up", async () => {
		const g = printingGalopin();
		createAppNode(
			() => node,
			() => {}
		).apply(g);
		const out = (await g.exec(["x"], { quiet: true })).output;
		expect(out).toContain(`PATH=/app/node/bin${delimiter}/usr/bin:/bin`);
		expect(out).toContain("NODE=/app/node/bin");
	});

	it("is looked up once, and never put on PATH twice", () => {
		let calls = 0;
		const appNode = createAppNode(
			() => (calls++, node),
			() => {}
		);
		const g = printingGalopin();
		appNode.apply(g);
		appNode.apply(g);
		appNode.get();
		expect(calls).toBe(1);
	});

	it("leaves PATH alone when the app has none (a development run) or it cannot be installed", async () => {
		const errors: unknown[] = [];
		const g = printingGalopin();
		createAppNode(
			() => undefined,
			() => {}
		).apply(g);
		createAppNode(
			() => {
				throw new Error("copy failed");
			},
			(e) => errors.push(e)
		).apply(g);
		expect((await g.exec(["x"], { quiet: true })).output).toContain("PATH=/usr/bin:/bin");
		expect(errors).toHaveLength(1);
	});
});
