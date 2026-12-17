package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"galopin/internal/mcpconn"
	"galopin/internal/pwmcp"
)

// The Playwright engine (ADR 0144): Microsoft's @playwright/mcp, driven by the chat model itself,
// offered to Cerea as the managed local connector "cerea-playwright". galopin owns the ceiling:
// which tools exist, no capability groups, no page-registered tools, one process, its own profile
// and output folder. Cerea owns the judgement (approvals), not this file.

// playwrightTools is the ceiling: Playwright MCP 0.0.87's core and tabs tools, less the three
// that cannot be offered to a model: browser_run_code_unsafe (arbitrary code in the process on this
// machine), browser_network_request (full request headers, cookies and Authorization included),
// and browser_close (nothing a task needs). Launched without --caps, the opt-in groups
// (coordinate clicks, cookies and storage, network routing, devtools) do not exist at all.
var playwrightTools = []string{
	"browser_snapshot", "browser_find", "browser_console_messages", "browser_network_requests",
	"browser_take_screenshot", "browser_wait_for", "browser_navigate", "browser_navigate_back",
	"browser_click", "browser_type", "browser_press_key", "browser_fill_form",
	"browser_select_option", "browser_hover", "browser_drag", "browser_drop",
	"browser_file_upload", "browser_handle_dialog", "browser_evaluate", "browser_tabs",
	"browser_resize", "browser_emulate_media",
}

// playwrightRefused are the tools a managed entry must never list, whatever else changes.
var playwrightRefused = []string{"browser_run_code_unsafe", "browser_network_request", "browser_close"}

// playwrightInfo is what `setup --engine playwright` learned, kept in playwright.json.
type playwrightInfo struct {
	Node    string `json:"node"`
	NodeVer string `json:"nodeVersion"`
	// MCP is the @playwright/mcp version installed.
	MCP string `json:"mcp"`
	// Browser is "chrome" (an installed Google Chrome) or "chromium" (downloaded into galopin's
	// directory); Version is its version.
	Browser    string `json:"browser"`
	Version    string `json:"version"`
	ChromePath string `json:"chromePath,omitempty"`
	// Sandbox says whether Chromium's own sandbox works here; when it does not, the entry says
	// --no-sandbox, as the cerea runtime does.
	Sandbox bool `json:"sandbox"`
	// ConnectFile is set when the engine drives the Cerea desktop app's browser panel instead of a
	// browser of its own: the file the app writes its per-start endpoint to.
	ConnectFile string `json:"connectFile,omitempty"`
}

// desktopConnectFile is the desktop app's endpoint file when this computer is the app's: given on
// the command line, or already recorded (by this setup, or on a computer being migrated from the
// retired runtime, in its browser.json). Empty for a CLI or standalone computer.
func desktopConnectFile(p browserPaths, f browserFlags, fromSetup bool) (string, error) {
	cf := f.connectFile
	if cf == "" && fromSetup {
		cf = legacyConnectFile(p)
	}
	if cf == "" {
		if pw, err := readPlaywrightInfo(p); err == nil {
			cf = pw.ConnectFile
		}
	}
	if cf != "" && !filepath.IsAbs(cf) {
		return "", errors.New("--connect-file needs an absolute path")
	}
	return cf, nil
}

func playwrightMCPVersion() string {
	var p struct {
		Dependencies map[string]string `json:"dependencies"`
	}
	_ = json.Unmarshal(pwmcp.PackageJSON, &p)
	return p.Dependencies["@playwright/mcp"]
}

func installedPlaywrightMCP(p browserPaths) string {
	b, err := os.ReadFile(filepath.Join(p.pwDir, "node_modules", "@playwright", "mcp", "package.json"))
	if err != nil {
		return ""
	}
	var v struct {
		Version string `json:"version"`
	}
	_ = json.Unmarshal(b, &v)
	return v.Version
}

// playwrightSelfTest starts the browser once, headless on a throw-away profile, with its sandbox
// and failing that without, and prints {"ok":true,"sandbox":bool,"version":"..."}. It runs inside
// the install directory so playwright-core resolves from there.
const playwrightSelfTest = `
import { chromium } from "playwright-core";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const channel = process.argv[1] || undefined;
const dir = await mkdtemp(join(tmpdir(), "cerea-pw-selftest-"));
let last = "";
try {
  for (const sandbox of [true, false]) {
    try {
      const ctx = await chromium.launchPersistentContext(dir, { headless: true, chromiumSandbox: sandbox, ...(channel ? { channel } : {}) });
      const version = ctx.browser()?.version() ?? "";
      await ctx.close();
      console.log(JSON.stringify({ ok: true, sandbox, version }));
      process.exit(0);
    } catch (e) { last = String(e && e.message || e).split("\n")[0]; }
  }
  console.log(JSON.stringify({ ok: false, error: last }));
  process.exit(1);
} finally { await rm(dir, { recursive: true, force: true }); }
`

// playwrightSetup installs the browser and, on a computer that still has the retired runtime, moves
// it over (browser_migrate.go).
func playwrightSetup(ctx context.Context, env *browserEnv, f browserFlags) error {
	p := pathsFor(env.stateDir)
	legacy := env.hasLegacyBrowser(p)
	old := env.legacyEntry()
	if err := playwrightInstall(ctx, env, f); err != nil {
		return err
	}
	if !legacy {
		return nil
	}
	return migrateLegacyBrowser(env, f, p, old)
}

func playwrightInstall(ctx context.Context, env *browserEnv, f browserFlags) error {
	p := pathsFor(env.stateDir)
	node, err := env.lookPath("node")
	if err != nil {
		return errors.New("Node.js is not installed (or not on PATH). The Playwright engine needs Node 22.18 or newer: install it from https://nodejs.org or with your package manager, then run this again. galopin installs nothing system-wide")
	}
	out, err := env.run(ctx, "", nil, node, "--version")
	if err != nil {
		return fmt.Errorf("could not run %s --version: %w", node, err)
	}
	version := strings.TrimSpace(string(out))
	if !nodeOK(version) {
		return fmt.Errorf("Node %s is too old: the Playwright engine needs Node %d.%d or newer", version, nodeMinMajor, nodeMinMinor)
	}
	npm, err := env.lookPath("npm")
	if err != nil {
		return errors.New("npm is not installed (it normally comes with Node.js); the engine is installed with it")
	}
	env.say("Node %s at %s", version, node)

	if err := os.MkdirAll(p.pwDir, 0o700); err != nil {
		return err
	}
	tighten(p.dir)
	if err := writeFileAtomic(filepath.Join(p.pwDir, "package.json"), pwmcp.PackageJSON, 0o600); err != nil {
		return err
	}
	// The lock carries each tarball's sha512: `npm ci` installs those exact artifacts or fails.
	if err := writeFileAtomic(filepath.Join(p.pwDir, "package-lock.json"), pwmcp.Lock, 0o600); err != nil {
		return err
	}
	pinned := playwrightMCPVersion()
	if installedPlaywrightMCP(p) == pinned && pinned != "" {
		env.say("@playwright/mcp %s is already installed", pinned)
	} else {
		env.say("Installing @playwright/mcp %s (npm ci from a lockfile with sha512 hashes, into %s) ...", pinned, p.pwDir)
		if out, err := env.run(ctx, p.pwDir, nil, npm, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"); err != nil {
			return fmt.Errorf("npm install failed: %w\n%s", err, tail(out))
		}
	}

	// The desktop app owns the browser: nothing to download or try.
	connectFile, err := desktopConnectFile(p, f, true)
	if err != nil {
		return err
	}
	if connectFile != "" {
		info := playwrightInfo{Node: node, NodeVer: version, MCP: pinned, Browser: "desktop", Version: "app", Sandbox: true, ConnectFile: connectFile}
		body, _ := json.MarshalIndent(info, "", "\t")
		if err := writeFileAtomic(p.pwInfo, append(body, '\n'), 0o600); err != nil {
			return err
		}
		env.say("Playwright will drive the Cerea desktop app's browser panel (%s). No browser was installed.", connectFile)
		env.say("Done. Next: galopin browser enable")
		return nil
	}
	browsersEnv := []string{"PLAYWRIGHT_BROWSERS_PATH=" + p.browsers}
	type selfTest struct {
		OK      bool   `json:"ok"`
		Sandbox bool   `json:"sandbox"`
		Version string `json:"version"`
		Error   string `json:"error"`
	}
	try := func(channel string) (*selfTest, error) {
		args := []string{"--input-type=module", "-e", playwrightSelfTest}
		if channel != "" {
			args = append(args, channel)
		}
		out, err := env.run(ctx, p.pwDir, browsersEnv, node, args...)
		var st selfTest
		if jerr := json.Unmarshal(lastLine(out), &st); jerr != nil || !st.OK {
			msg := firstNonEmpty(st.Error, string(tail(out)))
			if err != nil {
				msg = fmt.Sprintf("%v: %s", err, msg)
			}
			return nil, errors.New(msg)
		}
		return &st, nil
	}
	info := playwrightInfo{Node: node, NodeVer: version, MCP: pinned}
	var st *selfTest
	if chrome := env.findChrome(); chrome != "" {
		env.say("Found Google Chrome at %s", chrome)
		if got, err := try("chrome"); err == nil {
			st = got
			info.Browser, info.Version, info.ChromePath = "chrome", got.Version, chrome
			env.say("Google Chrome %s starts: nothing is downloaded.", got.Version)
		} else {
			env.say("Google Chrome did not start (%v); using Chromium instead.", err)
		}
	}
	if st == nil {
		env.say("Installing Chromium into %s ...", p.browsers)
		cli := filepath.Join("node_modules", "playwright-core", "cli.js")
		if out, err := env.run(ctx, p.pwDir, browsersEnv, node, cli, "install", "chromium"); err != nil {
			return fmt.Errorf("installing Chromium failed: %w\n%s", err, tail(out))
		}
		got, err := try("")
		if err != nil {
			return fmt.Errorf("the browser did not start: %w", err)
		}
		st = got
		info.Browser, info.Version = "chromium", got.Version
		env.say("Chromium %s starts.", got.Version)
	}
	info.Sandbox = st.Sandbox
	body, _ := json.MarshalIndent(info, "", "\t")
	if err := writeFileAtomic(p.pwInfo, append(body, '\n'), 0o600); err != nil {
		return err
	}
	if !st.Sandbox {
		env.say("Note: the browser's sandbox does not work on this machine (a restricted user namespace or a container), so it will run without it. Pages it opens are then not isolated from your user account: use it for sites you trust, or fix the restriction and run setup again.")
	}
	env.say("Done. Next: galopin browser enable")
	return nil
}

func readPlaywrightInfo(p browserPaths) (*playwrightInfo, error) {
	b, err := os.ReadFile(p.pwInfo)
	if err != nil {
		return nil, errors.New("the Playwright engine is not set up yet: run 'galopin browser setup' first")
	}
	var info playwrightInfo
	if err := json.Unmarshal(b, &info); err != nil {
		return nil, fmt.Errorf("%s is unreadable: run 'galopin browser setup' again", p.pwInfo)
	}
	return &info, nil
}

// playwrightArgs is Playwright MCP's command line. No key and no secret is ever an argument. There
// is deliberately no --caps: coordinate clicks, cookie and storage access, network routing and
// devtools stay off.
func playwrightArgs(p browserPaths, info *playwrightInfo, headless, noSandbox bool) []string {
	args := []string{p.pwCLI, "--user-data-dir", p.pwProfile}
	// Playwright MCP launches the "chrome" channel unless told otherwise, so the downloaded
	// Chromium has to be named: without it every call fails on a machine with no Google Chrome.
	if info.Browser == "chrome" {
		args = append(args, "--browser", "chrome")
	} else {
		args = append(args, "--browser", "chromium")
	}
	if headless {
		args = append(args, "--headless")
	}
	if noSandbox {
		args = append(args, "--no-sandbox")
	}
	// No --snapshot-mode: the default (0.0.87 has only "full" and "none") returns a link to a snapshot
	// file and a small diff from acting calls, and the page text only from browser_snapshot,
	// browser_find and browser_evaluate. The files sit in the 0700 output folder.
	return append(args, "--no-webmcp", "--output-dir", p.pwOut)
}

func playwrightEnable(env *browserEnv, f browserFlags) error {
	p := pathsFor(env.stateDir)
	info, err := readPlaywrightInfo(p)
	if err != nil {
		return err
	}
	if _, err := os.Stat(p.pwCLI); err != nil {
		return errors.New("the Playwright engine is not installed: run 'galopin browser setup' first")
	}
	connectFile, err := desktopConnectFile(p, f, false)
	if err != nil {
		return err
	}
	if connectFile != "" {
		return playwrightEnableDesktop(env, p, connectFile)
	}
	if f.headed {
		if !env.hasDisplay() {
			return errors.New("--headed needs a display, and this machine has none")
		}
	}
	headless := !env.hasDisplay() || f.headless
	noSandbox := f.noSandbox || !info.Sandbox
	for _, d := range []string{p.pwProfile, p.pwOut} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return err
		}
	}
	tighten(p.dir)
	tighten(p.pwProfile)
	tighten(p.pwOut)
	// Cerea reads this to say, for Open browser, that there is no window to show a page in.
	description := "Browser for Cerea's chat, Playwright MCP (managed by 'galopin browser'; do not edit)"
	if headless {
		description += "; the browser runs without a window"
	}
	entry := browserEntry{
		Command:      info.Node,
		Args:         playwrightArgs(p, info, headless, noSandbox),
		Env:          map[string]string{"PLAYWRIGHT_BROWSERS_PATH": p.browsers},
		Description:  description,
		AllowedTools: playwrightTools,
		Cwd:          p.pwOut,
	}
	raw, _ := json.Marshal(entry)
	if _, err := editMcpServers(env.mcpPath, playwrightConnectorName, raw); err != nil {
		return err
	}
	env.dropLegacyEntry()
	mode := "with a window"
	if headless {
		mode = "headless"
	}
	env.say("Enabled the local connector %q in %s (%s).", playwrightConnectorName, env.mcpPath, mode)
	env.say("Profile (your logins stay here): %s", p.pwProfile)
	env.say("Downloads and screenshots go to %s", p.pwOut)
	if noSandbox {
		env.say("Chromium runs without its sandbox on this machine.")
	}
	env.say("galopin picks the change up by itself if it is running; otherwise start it with 'galopin run'.")
	return nil
}

// playwrightEnableDesktop registers the engine in connect mode: Playwright drives the Cerea desktop
// app's own browser panel, reached through the endpoint file the app rewrites at each start. The
// entry runs galopin itself ('browser mcp-launch'), so mcp.json holds the file's path and never the
// secret in it.
func playwrightEnableDesktop(env *browserEnv, p browserPaths, connectFile string) error {
	info, _ := readPlaywrightInfo(p)
	exe, err := env.executable()
	if err != nil {
		return fmt.Errorf("could not find galopin's own path: %w", err)
	}
	tighten(p.dir)
	if err := os.MkdirAll(p.pwOut, 0o700); err != nil {
		return err
	}
	tighten(p.pwOut)
	if info != nil && info.ConnectFile != connectFile {
		info.ConnectFile = connectFile
		body, _ := json.MarshalIndent(info, "", "\t")
		if err := writeFileAtomic(p.pwInfo, append(body, '\n'), 0o600); err != nil {
			return err
		}
	}
	entry := browserEntry{
		Command:      exe,
		Args:         []string{"browser", "mcp-launch", "--connect-file", connectFile, "--state-dir", env.stateDir},
		Env:          map[string]string{},
		Description:  "Browser for Cerea's chat, Playwright MCP in the Cerea desktop app (managed by 'galopin browser'; do not edit)",
		AllowedTools: playwrightTools,
		Cwd:          p.pwOut,
	}
	raw, _ := json.Marshal(entry)
	if _, err := editMcpServers(env.mcpPath, playwrightConnectorName, raw); err != nil {
		return err
	}
	env.dropLegacyEntry()
	env.say("Enabled the local connector %q in %s (the Cerea desktop app's browser panel).", playwrightConnectorName, env.mcpPath)
	env.say("Downloads and screenshots go to %s", p.pwOut)
	env.say("Open the desktop app for the browser to answer.")
	return nil
}

// playwrightLaunch is what the desktop-mode entry runs ('galopin browser mcp-launch'): at channel
// open it reads the app's per-start endpoint and replaces itself with the pinned Playwright MCP,
// which attaches over `ws+unix://<socket>:/cdp/<secret>` (no debugging port exists). The endpoint is
// handed over in the environment of that one process (never its arguments) and is never printed, logged or stored here.
func playwrightLaunch(env *browserEnv, f browserFlags) error {
	if f.connectFile == "" || !filepath.IsAbs(f.connectFile) {
		return errors.New("mcp-launch needs --connect-file with an absolute path")
	}
	p := pathsFor(env.stateDir)
	info, err := readPlaywrightInfo(p)
	if err != nil {
		return err
	}
	if _, err := os.Stat(p.pwCLI); err != nil {
		return errors.New("the Playwright engine is not installed: run 'galopin browser setup' first")
	}
	raw, err := os.ReadFile(f.connectFile)
	if err != nil {
		return errors.New("the Cerea desktop app's browser is not available: open the app (it writes its browser's address when it starts), then try again")
	}
	endpoint := strings.TrimSpace(string(raw))
	if !strings.HasPrefix(endpoint, "ws+unix://") || strings.ContainsAny(endpoint, " \t\r\n\x00") {
		return errors.New("the Cerea desktop app's browser address file is not in the expected form: restart the app")
	}
	if err := os.MkdirAll(p.pwOut, 0o700); err != nil {
		return err
	}
	tighten(p.pwOut)
	// By environment, not argv: any local user can read a process's arguments with ps (macOS, Linux
	// without hidepid), but not its environment. @playwright/mcp reads PLAYWRIGHT_MCP_CDP_ENDPOINT.
	// Playwright MCP also allows file access under its working directory: make that the output folder,
	// the only root.
	if err := os.Chdir(p.pwOut); err != nil {
		return err
	}
	argv := []string{info.Node, p.pwCLI, "--no-webmcp", "--output-dir", p.pwOut}
	envv := []string{}
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "PLAYWRIGHT_MCP_CDP_ENDPOINT=") {
			envv = append(envv, kv)
		}
	}
	return env.exec(info.Node, argv, append(envv, "PLAYWRIGHT_MCP_CDP_ENDPOINT="+endpoint))
}

func playwrightStatus(ctx context.Context, env *browserEnv) error {
	p := pathsFor(env.stateDir)
	line := func(k, v string) { env.say("%-12s %s", k+":", v) }
	line("browser", "Playwright MCP, driven by the chat model")
	var entry *mcpconn.Entry
	if entries, err := mcpconn.Load(env.mcpPath, os.LookupEnv); err == nil {
		for _, e := range entries {
			switch e.Name {
			case playwrightConnectorName:
				entry = e
			case legacyBrowserConnectorName:
				line("old runtime", "the retired \"cerea-browser\" entry is still in mcp.json (run 'galopin browser setup' to replace it)")
			}
		}
	}
	if v := installedPlaywrightMCP(p); v == "" {
		line("playwright", "not installed (run 'galopin browser setup')")
	} else if v != playwrightMCPVersion() {
		line("playwright", "@playwright/mcp "+v+" (this galopin pins "+playwrightMCPVersion()+"; run setup)")
	} else {
		line("playwright", "@playwright/mcp "+v)
	}
	if info, err := readPlaywrightInfo(p); err != nil {
		line("chrome", "not checked (run 'galopin browser setup')")
	} else {
		sandbox := "sandboxed"
		if !info.Sandbox {
			sandbox = "no sandbox on this machine"
		}
		label := "Chromium " + info.Version + " (downloaded)"
		if info.Browser == "chrome" {
			label = "Google Chrome " + info.Version + " (installed)"
		}
		line("chrome", fmt.Sprintf("%s, %s; node %s", label, sandbox, info.NodeVer))
	}
	if entry == nil {
		line("registered", "no (run 'galopin browser enable')")
		return nil
	}
	if entry.Invalid != "" {
		line("registered", "yes, but invalid: "+entry.Invalid)
		return nil
	}
	mode := "with a window"
	for i, a := range entry.Args {
		if a == "--headless" {
			mode = "headless"
		}
		if a == "mcp-launch" && i > 0 && entry.Args[i-1] == "browser" {
			mode = "in the Cerea desktop app's browser panel"
		}
	}
	state := "yes, " + mode
	if entry.Disabled {
		state = "yes, but disabled in mcp.json"
	}
	line("registered", state+" ("+env.mcpPath+")")
	if entry.Disabled {
		return nil
	}
	cctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	res, err := env.check(cctx, mcpconn.Config{Path: env.mcpPath, StateDir: env.stateDir, Logf: func(string, ...any) {}}, playwrightConnectorName)
	if err != nil {
		line("responding", "no: "+err.Error())
		return exitError{code: 1, err: errors.New("the Playwright engine does not answer")}
	}
	have := map[string]bool{}
	for _, t := range res.Tools {
		have[t] = true
	}
	var missing []string
	for _, t := range []string{"browser_navigate", "browser_snapshot", "browser_click"} {
		if !have[t] {
			missing = append(missing, t)
		}
	}
	if len(missing) > 0 {
		line("responding", "yes, but without "+strings.Join(missing, ", "))
		return exitError{code: 1, err: errors.New("the Playwright engine is missing tools")}
	}
	line("responding", fmt.Sprintf("yes (%s %s, %d tools)", res.ServerName, res.ServerVersion, len(res.Tools)))
	return nil
}
