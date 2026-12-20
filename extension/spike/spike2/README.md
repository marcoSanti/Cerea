# Spike 2 (ADR 0149, decision 3): unmodified Playwright MCP in `--extension` mode

Question: can the server run `@playwright/mcp` 0.0.87 unmodified in its extension mode (extension
protocol v3) while Cerea only tunnels bytes to an extension that speaks the extension side?

```text
Playwright MCP --extension --executable-path launcher.mjs      (unmodified, stdio)
   | serves ws://127.0.0.1:<port>/extension/<uuid>   (the "relay endpoint", raw CDP as JSON)
   | spawns launcher.mjs <chrome-extension://…/connect.html?mcpRelayUrl=…&protocolVersion=3&…>
launcher.mjs  -- POST /announce --> tunnel.mjs  (stands in for the machine link; opaque pipe, +delay)
tunnel.mjs  --ws /link, frames {sid, t, d}--> extension/background.js --chrome.debugger--> "Cerea" group tabs
```

| File | What |
| --- | --- |
| `launcher.mjs` | The fake "browser executable": hands the connect URL to the tunnel and exits |
| `tunnel.mjs` | Dials the `mcpRelayUrl`, carries every message as an opaque string to the extension and back; one-way delay; counters; a raw-injection hook for the ceiling tests |
| `extension/` | MV3 extension: the extension side of protocol v3 (browser-level CDP answered here), group-only, allowlist, creates the "Cerea" group when it starts |
| `lib2.mjs`, `harness.mjs`, `smoke.mjs` | Browser launch, MCP client, timings and ceiling checks (`smoke.mjs` is the two-call sanity run) |

```bash
cd extension/spike && npm install
cd spike2 && DELAYS=0,25,50 REPS=5 node harness.mjs     # writes results/run.json
```

Needs the same Chromium as spike 1 (`CHROMIUM_PATH`, default `/opt/pw-browsers/chromium`). Nothing
names a host or holds a secret; `PLAYWRIGHT_MCP_EXTENSION_TOKEN` is set to a dummy that nothing reads.
