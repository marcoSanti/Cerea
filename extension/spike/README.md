# Browser extension spike (ADR 0149)

A throwaway-but-kept spike that answers two questions before the extension is built:

1. Can the **pinned Playwright MCP** (`@playwright/mcp`, the version in
   `agent/internal/pwmcp/package.json`) drive browser tabs through a relay whose browser side is an
   MV3 extension using `chrome.debugger`?
2. How long does a tool call take when the debugger traffic has network latency?

Not shipped, not part of the app (`extension/` is ignored by the repository's ESLint config and has
its own `package.json`). Licence: Apache-2.0; `relay.mjs` is adapted from Microsoft's Playwright
extension relay, see `NOTICE`.

```text
Playwright MCP (stdio) --CDP ws--> relay.mjs --ws, +delay--> extension (service worker) --chrome.debugger--> tabs in the "Cerea" group
```

| File               | What                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `relay.mjs`        | CDP browser endpoint (`/cdp`) for Playwright MCP, extension socket (`/extension`), one-way delay, counters (`/stats`) |
| `extension/`       | MV3 extension: "Cerea" tab group, debugger only on group tabs, method denylist, new tabs join the group               |
| `harness.mjs`      | Starts a test site, the relay, Chromium with the unpacked extension and Playwright MCP; times the tools               |
| `lib.mjs`, `site/` | Browser launch, MCP client, the test site (form, `target=_blank`, `window.open`, 500 elements)                        |
| `summarize.mjs`    | Prints the tables from `results/run.json`                                                                             |

## Run

```bash
cd extension/spike
npm install                                   # pins the same @playwright/mcp as galopin
DELAYS=0,25,50 REPS=5 node harness.mjs        # one-way delays in ms; writes results/run.json
node summarize.mjs
```

Needs a Chromium that loads unpacked extensions (the Playwright image's full `chromium`, not the
headless shell): `CHROMIUM_PATH=/path/to/chrome`. It runs with `--headless=new`; with a display (or
`xvfb-run`) set `XVFB=1` to run headed. The browser's own Playwright connection in the harness is
only there to launch it and to inspect tabs.

The extension reads the relay address from `config.json`, which the harness writes into a temporary
copy of `extension/`. Nothing in the spike names a host or holds a secret.

## What it does not do

No sign-in, no machine link, no side panel, no approval gate, no idle detach, no reconnect token:
all of that is the build, not the spike. The relay accepts one extension and one Playwright
connection, and no authentication (it listens on loopback only).
