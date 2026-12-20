#!/usr/bin/env node
// A stand-in for the browser executable that Playwright MCP's extension mode spawns
// (spawn(executablePath, [..., "chrome-extension://<id>/connect.html?mcpRelayUrl=…"])).
// It does not start a browser: it hands the URL to the Cerea tunnel and exits.
import http from "node:http";

const ctl = process.env.CEREA_TUNNEL_CTL; // host:port of the tunnel's control listener
const url = process.argv[process.argv.length - 1];
const req = http.request(
	{ host: ctl.split(":")[0], port: Number(ctl.split(":")[1]), method: "POST", path: "/announce" },
	(res) => res.resume().on("end", () => process.exit(0))
);
req.on("error", () => process.exit(1));
req.end(JSON.stringify({ argv: process.argv.slice(2), url }));
