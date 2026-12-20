import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const CHROMIUM = process.env.CHROMIUM_PATH || "/opt/pw-browsers/chromium";

// Chromium with the unpacked extension; its config.json points at the relay.
export async function launchBrowser(relayUrl) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cerea-spike-"));
	const extDir = path.join(tmp, "extension");
	fs.cpSync(path.join(here, "extension"), extDir, { recursive: true });
	fs.writeFileSync(path.join(extDir, "config.json"), JSON.stringify({ relayUrl }));
	const ctx = await chromium.launchPersistentContext(path.join(tmp, "profile"), {
		executablePath: CHROMIUM,
		headless: false, // the new headless mode is chosen by the flag below (or xvfb-run)
		args: [
			...(process.env.XVFB ? [] : ["--headless=new"]),
			`--disable-extensions-except=${extDir}`,
			`--load-extension=${extDir}`,
			"--no-sandbox",
		],
		ignoreDefaultArgs: ["--disable-extensions"],
	});
	// The harness is itself a Playwright client of this browser; a client without a dialog listener
	// dismisses every dialog, which would hide the dialog from Playwright MCP.
	const keep = (p) => p.on("dialog", () => {});
	ctx.pages().forEach(keep);
	ctx.on("page", keep);
	return { ctx, tmp };
}

export async function startMcp(cdpUrl, extraArgs = []) {
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [
			path.join(here, "node_modules/@playwright/mcp/cli.js"),
			"--cdp-endpoint",
			cdpUrl,
			...extraArgs,
		],
		stderr: "pipe",
		cwd: fs.mkdtempSync(path.join(os.tmpdir(), "cerea-spike-mcp-")),
	});
	const client = new Client({ name: "cerea-spike", version: "0.0.0" });
	let err = "";
	transport.stderr?.on("data", (d) => (err += d));
	await client.connect(transport);
	return { client, close: () => client.close(), stderr: () => err };
}

export const text = (r) =>
	(r.content || [])
		.filter((c) => c.type === "text")
		.map((c) => c.text)
		.join("\n");
