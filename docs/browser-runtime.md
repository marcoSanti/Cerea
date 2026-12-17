# The browser on your computer

!!! info "For users who want Cerea's chat to use a browser on their own computer"

    `galopin browser` sets up and manages the browser that Cerea's chat drives on a computer you
    control: your laptop, or a development server. For what the assistant does with it and how
    approvals work, see [Browser use](browser-use.md); for local connectors in general, see
    [Local connectors](local-connectors.md).

The browser is Microsoft's **Playwright MCP**, installed by galopin into its own directory and
offered to the chat as a [local connector](local-connectors.md) named `cerea-playwright`, so it
travels over the link galopin already has: no port is opened. It keeps its **own profile** on your
computer, so you can sign in to a site by hand once and the assistant can use that session. Nothing is
installed system-wide, and nothing is sent anywhere by the browser itself (it has no telemetry).

(Until ADR 0144 the browser was Cerea's own runtime, `cerea-browser`, driven by a `browse` tool. It is
gone: see "Moving from the old browser" below.)

## Set it up

You need Node.js 22.18 or newer (from [nodejs.org](https://nodejs.org) or your package manager) and a
computer that [runs galopin](agent-machines.md).

```sh
galopin browser setup     # once, and again after a galopin update
galopin browser enable    # offer it to Cerea
galopin browser status    # installed? offered? answering?
galopin browser disable   # take it away again (the profile and its logins are kept)
```

`setup` writes the pinned package files into `<config-dir>/galopin/browser/playwright-mcp`, installs
`@playwright/mcp` there with `npm ci` from a lockfile that carries every tarball's sha512 (those exact
files are fetched or the install fails), starts the browser once to check it works, and prints each step.

- **An installed Google Chrome is used when there is one**, and then no browser is downloaded at all.
  It runs with galopin's own profile, never your own Chrome profile (which is locked while Chrome runs
  and private to you).
- Only when there is no Chrome, or it will not start, is Playwright's Chromium downloaded into
  `<config-dir>/galopin/browser/ms-playwright`.
- `enable` shows the window when the computer has a display; `enable --headless` never does (for a
  server). `--no-sandbox` is added by itself when Chromium's sandbox does not work here (see below).
- There is no engine choice: Playwright is the only browser. `--engine playwright` is still accepted and does nothing (older desktop apps pass it); any other `--engine` value fails.

galopin picks the change up by itself if it is running; otherwise start it with `galopin run`.

### What the browser may do (the ceiling)

galopin launches Playwright MCP with no capability groups and a short list of tools: reading a page,
clicking, typing, choosing, uploading a file from your shared folders, handling a dialog, tabs and
screenshots. It does **not** offer `browser_run_code_unsafe` (arbitrary code in galopin),
`browser_network_request` (full request headers, cookies included) or `browser_close`, and it has no
coordinate clicks, cookie and storage access, network routing or devtools. That list is the most a
compromised browser could do. What the assistant is **allowed** to do inside it is Cerea's decision,
made before each call (see [Browser use](browser-use.md)).

## Signing in to a site

The browser keeps its own profile in `<config-dir>/galopin/browser/playwright-profile`. Sign in to a
site once, by hand: with a window (`enable` on a computer with a display), or in the desktop app's
panel. The assistant then works in that session. `galopin browser disable --remove-profile` deletes the
profile and its logins.

## In the desktop app

With `--connect-file PATH` (the Cerea desktop app passes it), no browser is installed or tried: the
entry starts `galopin browser mcp-launch`, which reads the app's per-start endpoint when the channel
opens and starts Playwright MCP against the app's own browser panel (its logins, its live view and
**Take over**) over a private socket. The endpoint is never written to `mcp.json` or the log. The app
runs `setup` and `enable` for you at pairing.

## Moving from the old browser

On a computer that still has the old `cerea-browser` entry, `galopin browser setup` finishes the move:
it replaces the entry with `cerea-playwright` (with a window or headless as the old one was), **moves
the old profile, with its logins, to the new browser** when the new profile does not exist yet, and
deletes the old runtime and its approval key. Where the desktop app's panel is the browser, the panel's
logins are the ones used; a standalone browser's old profile stays where it is. The desktop app runs
the move at its next start. A computer whose galopin was not updated keeps the old entry, which the chat
no longer uses (Connectors says so).

## Sandbox

Chromium runs in its own sandbox when the computer allows it. Some systems restrict the user namespaces
the sandbox needs (Ubuntu 24.04 and containers do, by default). `setup` notices, says so, and `enable`
then starts the browser without its sandbox: pages it opens are then not isolated from your user
account, so use the browser for sites you trust, or lift the restriction and run `setup` again.

## If something is off

| `galopin browser status` says         | What to do                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| `playwright: not installed`           | Run `galopin browser setup`.                                                          |
| `playwright: ... (this galopin pins)` | galopin was updated: run `galopin browser setup` again.                               |
| `registered: no`                      | Run `galopin browser enable`.                                                         |
| `old runtime: ... still in mcp.json`  | Run `galopin browser setup`: it replaces the retired entry.                           |
| `responding: no: ...`                 | The reason follows; `galopin connectors test cerea-playwright` shows its own message. |
