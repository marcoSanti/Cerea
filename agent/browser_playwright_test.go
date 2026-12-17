package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"galopin/internal/browserrt"
	"galopin/internal/mcpconn"
)

func pwEntry(t *testing.T, r *fakeBrowserRig) browserEntry {
	t.Helper()
	raw, ok := readServers(t, r.mcp)[playwrightConnectorName]
	if !ok {
		t.Fatalf("no %s entry: %v", playwrightConnectorName, readServers(t, r.mcp))
	}
	var e browserEntry
	if err := json.Unmarshal(raw, &e); err != nil {
		t.Fatal(err)
	}
	return e
}

func argAfter(args []string, flag string) string {
	for i, a := range args {
		if a == flag && i+1 < len(args) {
			return args[i+1]
		}
	}
	return ""
}

func TestPlaywrightSetupInstallsThePinnedLockedPackageAndIsIdempotent(t *testing.T) {
	r := newBrowserRig(t)
	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	p := pathsFor(r.state)
	if got, _ := os.ReadFile(filepath.Join(p.pwDir, "package-lock.json")); string(got) != string(browserrt.PlaywrightMCPLock) {
		t.Error("the lockfile was not written")
	}
	var pkg struct {
		Dependencies map[string]string `json:"dependencies"`
	}
	if err := json.Unmarshal(browserrt.PlaywrightMCPPackageJSON, &pkg); err != nil {
		t.Fatal(err)
	}
	// A pin, not a range.
	if v := pkg.Dependencies["@playwright/mcp"]; v == "" || strings.ContainsAny(v, "^~*<>|x") {
		t.Errorf("@playwright/mcp must be pinned exactly: %q", v)
	}
	if !strings.Contains(string(browserrt.PlaywrightMCPLock), "sha512-") {
		t.Error("the lock carries no integrity hashes")
	}
	npmRuns := 0
	for _, c := range r.calls {
		if strings.HasSuffix(c.name, "npm") {
			npmRuns++
			if c.args[0] != "ci" || c.dir != p.pwDir || !contains(c.args, "--ignore-scripts") || !contains(c.args, "--omit=dev") {
				t.Errorf("npm: %v in %s", c.args, c.dir)
			}
		}
	}
	if npmRuns != 1 {
		t.Errorf("npm ran %d times", npmRuns)
	}
	// The cerea runtime is not touched.
	if _, err := os.Stat(p.bundle); err == nil {
		t.Error("the playwright engine's setup wrote the cerea runtime")
	}
	info, err := readPlaywrightInfo(p)
	if err != nil || info.Browser != "chromium" || !info.Sandbox {
		t.Fatalf("%+v %v", info, err)
	}
	// Twice: nothing is installed again.
	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	npmRuns = 0
	for _, c := range r.calls {
		if strings.HasSuffix(c.name, "npm") {
			npmRuns++
		}
	}
	if npmRuns != 1 {
		t.Errorf("a second setup ran npm again (%d)", npmRuns)
	}
	if !strings.Contains(r.out.String(), "already installed") {
		t.Error(r.out.String())
	}
}

func TestPlaywrightSetupUsesChromeWhenItStartsAndNeedsNode(t *testing.T) {
	r := newBrowserRig(t)
	r.chrome = true
	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	info, _ := readPlaywrightInfo(pathsFor(r.state))
	if info.Browser != "chrome" || info.ChromePath == "" {
		t.Errorf("%+v", info)
	}
	if r.ranChromiumInstall() {
		t.Error("Chromium was downloaded though Chrome starts")
	}
	r2 := newBrowserRig(t)
	r2.hasNode = false
	if err := r2.run(t, "setup", "--engine", "playwright"); err == nil || !strings.Contains(err.Error(), "Node.js is not installed") {
		t.Errorf("%v", err)
	}
	r3 := newBrowserRig(t)
	r3.nodeVersion = "v20.1.0"
	if err := r3.run(t, "setup", "--engine", "playwright"); err == nil || !strings.Contains(err.Error(), "too old") {
		t.Errorf("%v", err)
	}
}

func TestPlaywrightEnableWritesTheManagedEntryInPlaceOfTheCereaOne(t *testing.T) {
	r := newBrowserRig(t)
	if err := r.run(t, "enable", "--engine", "playwright"); err == nil || !strings.Contains(err.Error(), "setup --engine playwright") {
		t.Fatalf("enable before setup: %v", err)
	}
	if err := r.run(t, "setup"); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(r.mcp, []byte(`{"extra":{"keep":true},"mcpServers":{"notes":{"command":"x"}}}`), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "enable"); err != nil {
		t.Fatal(err)
	}
	if _, ok := readServers(t, r.mcp)[browserConnectorName]; !ok {
		t.Fatal("cerea engine not enabled")
	}
	if err := r.run(t, "enable", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	servers := readServers(t, r.mcp)
	if _, ok := servers[browserConnectorName]; ok {
		t.Error("two engines at once: cerea-browser is still there")
	}
	if _, ok := servers["notes"]; !ok || len(servers) != 2 {
		t.Errorf("servers %v", servers)
	}
	if b, _ := os.ReadFile(r.mcp); !strings.Contains(string(b), `"extra"`) {
		t.Error("an unknown top-level key was lost")
	}
	p := pathsFor(r.state)
	e := pwEntry(t, r)
	if e.Command != "/fake/bin/node" || e.Args[0] != p.pwCLI {
		t.Errorf("%s %v", e.Command, e.Args)
	}
	if argAfter(e.Args, "--user-data-dir") != p.pwProfile || argAfter(e.Args, "--output-dir") != p.pwOut || contains(e.Args, "--snapshot-mode") {
		t.Errorf("args %v", e.Args)
	}
	if !contains(e.Args, "--no-webmcp") {
		t.Errorf("WebMCP must be off: %v", e.Args)
	}
	// A display and a working sandbox: a window, sandboxed, the bundled Chromium. Playwright MCP
	// launches Google Chrome unless told otherwise (found by the e2e on a machine without Chrome:
	// "Chromium distribution 'chrome' is not found"), so the entry must say "chromium".
	if contains(e.Args, "--headless") || contains(e.Args, "--no-sandbox") || argAfter(e.Args, "--browser") != "chromium" {
		t.Errorf("args %v", e.Args)
	}
	for _, a := range e.Args {
		if a == "--caps" || a == "--allow-unrestricted-file-access" || a == "--cdp-endpoint" || a == "--extension" {
			t.Errorf("a ceiling-widening flag: %v", e.Args)
		}
	}
	if e.Env["PLAYWRIGHT_BROWSERS_PATH"] != p.browsers {
		t.Errorf("env %v", e.Env)
	}
	for _, d := range []string{p.pwProfile, p.pwOut} {
		if st, err := os.Stat(d); err != nil || st.Mode().Perm() != 0o700 {
			t.Errorf("%s %v %v", d, st, err)
		}
	}
	// It is a valid entry for galopin's own parser, and the ceiling reads back.
	entries, err := mcpconn.Load(r.mcp, func(string) (string, bool) { return "", false })
	if err != nil {
		t.Fatal(err)
	}
	var got *mcpconn.Entry
	for _, x := range entries {
		if x.Name == playwrightConnectorName {
			got = x
		}
	}
	if got == nil || got.Invalid != "" || got.Transport != mcpconn.TransportStdio {
		t.Fatalf("%+v", got)
	}
	for _, refused := range playwrightRefused {
		if contains(got.AllowedTools, refused) {
			t.Errorf("%s is in the ceiling", refused)
		}
	}
	if len(got.AllowedTools) != len(playwrightTools) || !contains(got.AllowedTools, "browser_navigate") || !contains(got.AllowedTools, "browser_evaluate") {
		t.Errorf("ceiling %v", got.AllowedTools)
	}
	// Back to cerea: the playwright entry goes.
	if err := r.run(t, "enable", "--engine", "cerea"); err != nil {
		t.Fatal(err)
	}
	servers = readServers(t, r.mcp)
	if _, ok := servers[playwrightConnectorName]; ok {
		t.Error("two engines at once: cerea-playwright is still there")
	}
	if _, ok := servers[browserConnectorName]; !ok || len(servers) != 2 {
		t.Errorf("servers %v", servers)
	}
}

func TestPlaywrightEnableHeadlessWithoutADisplayChromeAndNoSandbox(t *testing.T) {
	r := newBrowserRig(t)
	r.chrome = true
	r.chromeSelfTest = `{"ok":true,"sandbox":false,"version":"142.0.7"}`
	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	r.env.getenv = func(string) string { return "" }
	if err := r.run(t, "enable", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	args := pwEntry(t, r).Args
	if !contains(args, "--headless") || !contains(args, "--no-sandbox") || argAfter(args, "--browser") != "chrome" {
		t.Errorf("args %v", args)
	}
	if err := r.run(t, "enable", "--engine", "playwright", "--headed"); err == nil || !strings.Contains(err.Error(), "needs a display") {
		t.Errorf("headed without a display: %v", err)
	}
	r.env.getenv = func(k string) string { return map[string]string{"DISPLAY": ":0"}[k] }
	if err := r.run(t, "enable", "--engine", "playwright", "--headless"); err != nil || !contains(pwEntry(t, r).Args, "--headless") {
		t.Errorf("--headless: %v", err)
	}
	// With a display, working sandbox, and --no-sandbox asked for.
	if err := r.run(t, "enable", "--engine", "playwright", "--no-sandbox"); err != nil || !contains(pwEntry(t, r).Args, "--no-sandbox") {
		t.Errorf("--no-sandbox: %v", err)
	}
}

func TestPlaywrightEngineFlagsAreChecked(t *testing.T) {
	r := newBrowserRig(t)
	for _, args := range [][]string{
		{"enable", "--engine", "selenium"},
		{"setup", "--engine", "playwright", "--bundled"},
		{"setup", "--engine", "playwright", "--connect-file", "relative/path"},
	} {
		if err := r.run(t, args...); err == nil {
			t.Errorf("%v accepted", args)
		}
	}
}

func TestPlaywrightDisableRemovesEitherEngineAndKeepsTheProfile(t *testing.T) {
	r := newBrowserRig(t)
	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "enable", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	r.out.Reset()
	if err := r.run(t, "disable"); err != nil {
		t.Fatal(err)
	}
	if len(readServers(t, r.mcp)) != 0 {
		t.Errorf("%v", readServers(t, r.mcp))
	}
	p := pathsFor(r.state)
	if _, err := os.Stat(p.pwProfile); err != nil || !strings.Contains(r.out.String(), p.pwProfile) {
		t.Errorf("profile should be kept and named: %v\n%s", err, r.out.String())
	}
	if err := r.run(t, "disable", "--remove-profile"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p.pwProfile); err == nil {
		t.Error("--remove-profile left the playwright profile")
	}
}

func TestBrowserStatusNamesTheEngine(t *testing.T) {
	r := newBrowserRig(t)
	if err := r.run(t, "setup"); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "enable"); err != nil {
		t.Fatal(err)
	}
	r.out.Reset()
	if err := r.run(t, "status"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(r.out.String(), "engine:") || !strings.Contains(r.out.String(), "cerea") {
		t.Errorf("%s", r.out.String())
	}

	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "enable", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	r.env.check = func(_ context.Context, cfg mcpconn.Config, name string) (*mcpconn.CheckResult, error) {
		if name != playwrightConnectorName {
			t.Errorf("checked %s", name)
		}
		return &mcpconn.CheckResult{ServerName: "Playwright", ServerVersion: "1.66.0", Tools: playwrightTools}, nil
	}
	r.out.Reset()
	if err := r.run(t, "status"); err != nil {
		t.Fatal(err)
	}
	out := r.out.String()
	for _, want := range []string{"engine:", "playwright (Playwright MCP", "@playwright/mcp " + playwrightMCPVersion(), "responding:", "yes (Playwright 1.66.0, 22 tools)"} {
		if !strings.Contains(out, want) {
			t.Errorf("status lacks %q:\n%s", want, out)
		}
	}
	// Missing core tools are an error.
	r.env.check = func(context.Context, mcpconn.Config, string) (*mcpconn.CheckResult, error) {
		return &mcpconn.CheckResult{Tools: []string{"browser_navigate"}}, nil
	}
	if err := r.run(t, "status"); err == nil {
		t.Error("a server without browser_snapshot passed")
	}
}

func TestPlaywrightIsNeverAnAgentSessionConnector(t *testing.T) {
	if !isBrowserConnector(playwrightConnectorName) || !isBrowserConnector(browserConnectorName) || isBrowserConnector("notes") {
		t.Error("isBrowserConnector")
	}
}

// ---- the desktop app's own browser (ADR 0144): the launcher entry and mcp-launch ----

const fakeEndpoint = "ws+unix:///run/user/1000/cerea/bridge.sock:/cdp/SECRETSECRETSECRET"

type launched struct {
	path string
	argv []string
	envv []string
}

func (l *launched) endpoint() string {
	for _, kv := range l.envv {
		if v, ok := strings.CutPrefix(kv, "PLAYWRIGHT_MCP_CDP_ENDPOINT="); ok {
			return v
		}
	}
	return ""
}

func rigWithLauncher(t *testing.T, r *fakeBrowserRig) *launched {
	t.Helper()
	got := &launched{}
	r.env.executable = func() (string, error) { return "/opt/cerea/galopin", nil }
	r.env.exec = func(path string, argv, envv []string) error {
		got.path, got.argv, got.envv = path, argv, envv
		return nil
	}
	return got
}

func TestPlaywrightDesktopSetupInstallsOnlyTheMCPAndEnableWritesTheLauncherEntry(t *testing.T) {
	r := newBrowserRig(t)
	rigWithLauncher(t, r)
	cf := filepath.Join(r.state, "profile", "cdp-endpoint")
	if err := r.run(t, "setup", "--engine", "playwright", "--connect-file", cf); err != nil {
		t.Fatal(err)
	}
	if r.ranChromiumInstall() {
		t.Error("a browser was installed though the desktop app owns it")
	}
	for _, c := range r.calls {
		if contains(c.args, "--input-type=module") {
			t.Errorf("the browser was tried: %v", c.args)
		}
	}
	info, err := readPlaywrightInfo(pathsFor(r.state))
	if err != nil || info.ConnectFile != cf || info.Browser != "desktop" {
		t.Fatalf("%+v %v", info, err)
	}
	// enable, with nothing said: the recorded connect file makes it the app's browser.
	if err := os.WriteFile(r.mcp, []byte(`{"mcpServers":{"cerea-browser":{"command":"old"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "enable", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	e := pwEntry(t, r)
	if e.Command != "/opt/cerea/galopin" {
		t.Errorf("command %q", e.Command)
	}
	want := []string{"browser", "mcp-launch", "--connect-file", cf, "--state-dir", r.state}
	if strings.Join(e.Args, " ") != strings.Join(want, " ") {
		t.Errorf("args %v", e.Args)
	}
	if _, still := readServers(t, r.mcp)[browserConnectorName]; still {
		t.Error("cerea-browser was kept beside cerea-playwright: one driver at a time")
	}
	if len(e.AllowedTools) != len(playwrightTools) {
		t.Errorf("tools %v", e.AllowedTools)
	}
	for _, bad := range playwrightRefused {
		if contains(e.AllowedTools, bad) {
			t.Errorf("refused tool %s listed", bad)
		}
	}
	b, _ := os.ReadFile(r.mcp)
	if strings.Contains(string(b), "SECRET") || strings.Contains(string(b), "ws+unix") {
		t.Errorf("mcp.json carries the endpoint: %s", b)
	}
}

func TestPlaywrightDesktopIsDetectedFromTheAppsOwnBrowserSetup(t *testing.T) {
	r := newBrowserRig(t)
	rigWithLauncher(t, r)
	cf := filepath.Join(r.state, "profile", "cdp-endpoint")
	// the app's own setup records the connect file in browser.json (the cerea engine's connect mode)
	if err := r.run(t, "setup", "--connect-file", cf); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "enable", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	if got := argAfter(pwEntry(t, r).Args, "--connect-file"); got != cf {
		t.Errorf("connect file %q", got)
	}
}

func TestPlaywrightStandaloneKeepsItsOwnProfileLaunchWithoutAConnectFile(t *testing.T) {
	r := newBrowserRig(t)
	rigWithLauncher(t, r)
	if err := r.run(t, "setup", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "enable", "--engine", "playwright"); err != nil {
		t.Fatal(err)
	}
	e := pwEntry(t, r)
	if e.Command == "/opt/cerea/galopin" || argAfter(e.Args, "--user-data-dir") == "" {
		t.Errorf("%+v", e)
	}
}

func TestMcpLaunchReadsTheEndpointAtOpenAndNeverPrintsIt(t *testing.T) {
	r := newBrowserRig(t)
	got := rigWithLauncher(t, r)
	cf := filepath.Join(r.state, "cdp-endpoint")
	if err := r.run(t, "setup", "--engine", "playwright", "--connect-file", cf); err != nil {
		t.Fatal(err)
	}
	// no file yet (the app is not running): a plain message, no exec
	err := r.run(t, "mcp-launch", "--connect-file", cf)
	if err == nil || !strings.Contains(err.Error(), "open the app") || got.path != "" {
		t.Fatalf("%v %+v", err, got)
	}
	// the app starts and writes its endpoint; the launcher, run afterwards, uses the new secret
	for _, ep := range []string{fakeEndpoint, strings.Replace(fakeEndpoint, "SECRETSECRETSECRET", "SECOND", 1)} {
		r.out.Reset()
		if err := os.WriteFile(cf, []byte(ep+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := r.run(t, "mcp-launch", "--connect-file", cf); err != nil {
			t.Fatal(err)
		}
		p := pathsFor(r.state)
		if got.path != "/fake/bin/node" || got.argv[1] != p.pwCLI {
			t.Errorf("%+v", got)
		}
		if got.endpoint() != ep {
			t.Errorf("endpoint not in the environment: %v", got.envv)
		}
		for _, a := range got.argv {
			if strings.Contains(a, "SECRET") || strings.Contains(a, "ws+unix") || a == "--cdp-endpoint" {
				t.Errorf("argv (readable with ps) holds the endpoint: %v", got.argv)
			}
		}
		if argAfter(got.argv, "--output-dir") != p.pwOut || !contains(got.argv, "--no-webmcp") || contains(got.argv, "--caps") {
			t.Errorf("flags %v", got.argv)
		}
		if strings.Contains(r.out.String(), "SECRET") || strings.Contains(r.out.String(), "ws+unix") {
			t.Errorf("the endpoint was printed: %s", r.out.String())
		}
	}
	if st, err := os.Stat(pathsFor(r.state).pwOut); err != nil || st.Mode().Perm()&0o077 != 0 {
		t.Errorf("output folder: %v %v", st, err)
	}
}

func TestMcpLaunchRefusesAMalformedEndpointWithoutQuotingIt(t *testing.T) {
	r := newBrowserRig(t)
	got := rigWithLauncher(t, r)
	cf := filepath.Join(r.state, "cdp-endpoint")
	if err := r.run(t, "setup", "--engine", "playwright", "--connect-file", cf); err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{"http://127.0.0.1:9222/devtools/browser/TOPSECRET", "ws+unix:///s:/cdp/TOPSECRET extra", ""} {
		_ = os.WriteFile(cf, []byte(body), 0o600)
		err := r.run(t, "mcp-launch", "--connect-file", cf)
		if err == nil || strings.Contains(err.Error(), "TOPSECRET") || got.path != "" {
			t.Errorf("%q: %v %+v", body, err, got)
		}
	}
	if err := r.run(t, "mcp-launch"); err == nil {
		t.Error("no --connect-file accepted")
	}
}
