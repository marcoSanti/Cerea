import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const spike = path.join(here, "..");
export const CHROMIUM = process.env.CHROMIUM_PATH || "/opt/pw-browsers/chromium";

// Chromium with the unpacked extension; its config.json points at the tunnel.
export async function launchBrowser(linkUrl) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cerea-spike2-"));
	const extDir = path.join(tmp, "extension");
	fs.cpSync(path.join(here, "extension"), extDir, { recursive: true });
	fs.writeFileSync(path.join(extDir, "config.json"), JSON.stringify({ linkUrl }));
	const ctx = await chromium.launchPersistentContext(path.join(tmp, "profile"), {
		executablePath: CHROMIUM,
		headless: false,
		args: [
			...(process.env.XVFB ? [] : ["--headless=new"]),
			`--disable-extensions-except=${extDir}`,
			`--load-extension=${extDir}`,
			"--no-sandbox",
		],
		ignoreDefaultArgs: ["--disable-extensions"],
	});
	const keep = (p) => p.on("dialog", () => {});
	ctx.pages().forEach(keep);
	ctx.on("page", keep);
	return { ctx, tmp };
}

// The UNMODIFIED Playwright MCP in its extension mode. Only supported options and env:
//   --extension, --executable-path <fake launcher>, PLAYWRIGHT_MCP_EXTENSION_TOKEN.
export async function startMcp(ctl, extraArgs = []) {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cerea-spike2-mcp-"));
	const transport = new StdioClientTransport({
		command: process.execPath,
		args: [
			path.join(spike, "node_modules/@playwright/mcp/cli.js"),
			"--extension",
			"--executable-path",
			path.join(here, "launcher.mjs"),
			...extraArgs,
		],
		// a stripped environment, as ADR 0149 decision 4 wants for the real child
		env: {
			PATH: process.env.PATH,
			HOME: cwd,
			CEREA_TUNNEL_CTL: ctl,
			PLAYWRIGHT_MCP_EXTENSION_TOKEN: "unused-by-cerea",
		},
		stderr: "pipe",
		cwd,
	});
	const client = new Client({ name: "cerea-spike2", version: "0.0.0" });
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
