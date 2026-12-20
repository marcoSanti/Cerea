import { startTunnel } from "./tunnel.mjs";
import { startSite } from "../site/server.mjs";
import { launchBrowser, startMcp, text } from "./lib2.mjs";
const site = await startSite();
const base = `http://127.0.0.1:${site.port}`;
const tun = await startTunnel();
const { ctx } = await launchBrowser(tun.linkUrl);
await tun.waitForExtension();
const mcp = await startMcp(tun.ctl, ["--session-name", "Cerea", "--session-color", "blue"]);
for (const [name, args] of [["browser_navigate",{url:base+"/"}],["browser_snapshot",{}]]) {
  const t=performance.now();
  const r = await mcp.client.callTool({name, arguments:args});
  console.log(name, Math.round(performance.now()-t),"ms", r.isError?"ERR":"ok", text(r).slice(0,400));
}
console.log(JSON.stringify(tun.announced), JSON.stringify(tun.stats()));
console.log("stderr:", mcp.stderr().slice(0,500));
process.exit(0);
