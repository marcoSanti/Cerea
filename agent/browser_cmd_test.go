package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"galopin/internal/mcpconn"
)

type runCall struct {
	dir  string
	env  []string
	name string
	args []string
}

type fakeBrowserRig struct {
	env   *browserEnv
	out   *bytes.Buffer
	calls []runCall
	state string
	mcp   string
	// selfTest is what the runtime's --self-test prints.
	selfTest string
	// nodeVersion is what node --version prints.
	nodeVersion string
	hasNPM      bool
	hasNode     bool
	// chrome says an installed Google Chrome is found; chromeSelfTest is what it prints.
	chrome         bool
	chromeSelfTest string
}

func newBrowserRig(t *testing.T) *fakeBrowserRig {
	t.Helper()
	r := &fakeBrowserRig{out: &bytes.Buffer{}, state: t.TempDir(), selfTest: `{"ok":true,"sandbox":true,"version":"158.0.1"}`, chromeSelfTest: `{"ok":true,"sandbox":true,"version":"142.0.7"}`, nodeVersion: "v24.22.2", hasNPM: true, hasNode: true}
	r.mcp = filepath.Join(r.state, "mcp.json")
	r.env = &browserEnv{
		stateDir: r.state,
		mcpPath:  r.mcp,
		goos:     "linux",
		getenv:   func(k string) string { return map[string]string{"DISPLAY": ":0"}[k] },
		exists:   func(path string) bool { return false },
		lookPath: func(name string) (string, error) {
			if name == "google-chrome" && r.chrome {
				return "/usr/bin/google-chrome", nil
			}
			if (name == "node" && r.hasNode) || (name == "npm" && r.hasNPM) {
				return "/fake/bin/" + name, nil
			}
			return "", errors.New("not found")
		},
		run: func(_ context.Context, dir string, env []string, name string, args ...string) ([]byte, error) {
			r.calls = append(r.calls, runCall{dir, env, name, args})
			switch {
			case len(args) == 1 && args[0] == "--version":
				return []byte(r.nodeVersion + "\n"), nil
			case len(args) > 0 && args[0] == "ci" && strings.HasSuffix(name, "npm"):
				pkg := filepath.Join(dir, "node_modules", "playwright-core")
				_ = os.MkdirAll(pkg, 0o755)
				_ = os.WriteFile(filepath.Join(pkg, "package.json"), []byte(`{"version":"1.65.2"}`), 0o644)
				mcp := filepath.Join(dir, "node_modules", "@playwright", "mcp")
				_ = os.MkdirAll(mcp, 0o755)
				_ = os.WriteFile(filepath.Join(mcp, "cli.js"), []byte("//"), 0o644)
				_ = os.WriteFile(filepath.Join(mcp, "package.json"), []byte(`{"version":"`+playwrightMCPVersion()+`"}`), 0o644)
				return nil, nil
			case contains(args, "--input-type=module") && len(args) == 4:
				return []byte(r.chromeSelfTest + "\n"), nil
			case contains(args, "--input-type=module"):
				return []byte(r.selfTest + "\n"), nil
			}
			return nil, nil
		},
		check: func(_ context.Context, cfg mcpconn.Config, name string) (*mcpconn.CheckResult, error) {
			return &mcpconn.CheckResult{ServerName: "Playwright", ServerVersion: "0.0.87", Tools: playwrightTools}, nil
		},
		out: r.out,
	}
	return r
}

func (r *fakeBrowserRig) run(t *testing.T, args ...string) error {
	t.Helper()
	return runBrowserWith(context.Background(), r.env, args)
}

func readServers(t *testing.T, path string) map[string]json.RawMessage {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var top struct {
		Servers map[string]json.RawMessage `json:"mcpServers"`
	}
	if err := json.Unmarshal(b, &top); err != nil {
		t.Fatalf("%v\n%s", err, b)
	}
	return top.Servers
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func TestBrowserSetupRefusesWithoutNodeOrWithAnOldOne(t *testing.T) {
	r := newBrowserRig(t)
	r.hasNode = false
	err := r.run(t, "setup")
	if err == nil || !strings.Contains(err.Error(), "Node.js is not installed") || !strings.Contains(err.Error(), "nothing system-wide") {
		t.Fatalf("%v", err)
	}
	if len(r.calls) != 0 {
		t.Error("something ran")
	}
	r = newBrowserRig(t)
	r.nodeVersion = "v22.17.0"
	if err := r.run(t, "setup"); err == nil || !strings.Contains(err.Error(), "too old") {
		t.Fatalf("%v", err)
	}
	r = newBrowserRig(t)
	r.hasNPM = false
	if err := r.run(t, "setup"); err == nil || !strings.Contains(err.Error(), "npm is not installed") {
		t.Fatalf("%v", err)
	}
}

func TestBrowserSetupNotesAMissingSandbox(t *testing.T) {
	r := newBrowserRig(t)
	r.selfTest = `{"ok":true,"sandbox":false,"version":"158.0.1"}`
	if err := r.run(t, "setup"); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(r.out.String(), "sandbox does not work") {
		t.Errorf("no warning:\n%s", r.out.String())
	}
	r = newBrowserRig(t)
	r.selfTest = `{"ok":false,"error":"no chromium"}`
	if err := r.run(t, "setup"); err == nil || !strings.Contains(err.Error(), "no chromium") {
		t.Fatalf("%v", err)
	}
}

func TestBrowserEnableLeavesAnInvalidMcpJsonAlone(t *testing.T) {
	r := newBrowserRig(t)
	_ = r.run(t, "setup")
	_ = os.WriteFile(r.mcp, []byte(`{not json`), 0o600)
	if err := r.run(t, "enable"); err == nil || !strings.Contains(err.Error(), "left alone") {
		t.Fatalf("%v", err)
	}
	if b, _ := os.ReadFile(r.mcp); string(b) != "{not json" {
		t.Error("the file was changed")
	}
}

func TestBrowserUnknownSubcommandAndExtraArguments(t *testing.T) {
	r := newBrowserRig(t)
	if err := r.run(t, "frobnicate"); err == nil {
		t.Error("unknown subcommand accepted")
	}
	if err := r.run(t, "status", "extra"); err == nil {
		t.Error("extra argument accepted")
	}
}

// ---- the approval key ----

func TestBrowserSetupNeedsNode2218(t *testing.T) {
	for _, tc := range []struct {
		v  string
		ok bool
	}{{"v22.17.9", false}, {"v22.18.0", true}, {"v22.22.1", true}, {"v23.0.0", true}, {"v24.22.2", true}, {"v20.19.0", false}, {"v18.19.0", false}, {"garbage", false}} {
		if nodeOK(tc.v) != tc.ok {
			t.Errorf("nodeOK(%q) = %v", tc.v, !tc.ok)
		}
	}
	r := newBrowserRig(t)
	r.nodeVersion = "v22.17.0"
	if err := r.run(t, "setup"); err == nil || !strings.Contains(err.Error(), "22.18") {
		t.Fatalf("%v", err)
	}
}

func TestFindChromePerOperatingSystem(t *testing.T) {
	has := map[string]bool{}
	e := &browserEnv{
		getenv: func(k string) string {
			return map[string]string{"HOME": "/Users/u", "ProgramFiles": `C:\Program Files`, "LocalAppData": `C:\Users\u\AppData\Local`}[k]
		},
		lookPath: func(string) (string, error) { return "", errors.New("no") },
		exists:   func(p string) bool { return has[p] },
	}
	e.goos = "darwin"
	if e.findChrome() != "" {
		t.Error("found a Chrome that is not there")
	}
	has["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"] = true
	if e.findChrome() != "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" {
		t.Error("macOS")
	}
	e.goos = "linux"
	has["/opt/google/chrome/chrome"] = true
	if e.findChrome() != "/opt/google/chrome/chrome" {
		t.Error("linux path")
	}
	e.goos = "windows"
	has[filepath.Join(`C:\Program Files`, "Google", "Chrome", "Application", "chrome.exe")] = true
	if !strings.HasSuffix(e.findChrome(), "chrome.exe") {
		t.Error("windows")
	}
}

func TestEnginePlaywrightIsAcceptedAsANoOpAndAnyOtherEngineIsRefused(t *testing.T) {
	r := newBrowserRig(t)
	for _, sub := range []string{"setup", "enable"} {
		if sub == "enable" {
			if err := r.run(t, "setup"); err != nil {
				t.Fatal(err)
			}
		}
		if err := r.run(t, sub, "--engine", "playwright"); err != nil {
			t.Errorf("%s --engine playwright: %v", sub, err)
		}
	}
	n := len(r.calls)
	for _, e := range []string{"cerea", "selenium"} {
		for _, sub := range []string{"setup", "enable"} {
			err := r.run(t, sub, "--engine", e)
			if err == nil || !strings.Contains(err.Error(), "is not known") || !strings.Contains(err.Error(), e) {
				t.Errorf("%s --engine %s: %v", sub, e, err)
			}
		}
	}
	if len(r.calls) != n {
		t.Error("a refused engine ran something")
	}
}

func TestBrowserDisableRemovesBothEntriesAndKeepsTheProfile(t *testing.T) {
	r := newBrowserRig(t)
	p := pathsFor(r.state)
	_ = os.WriteFile(r.mcp, []byte(`{"mcpServers":{"notes":{"command":"x"},"cerea-browser":{"command":"n"}}}`), 0o600)
	if err := r.run(t, "setup"); err != nil {
		t.Fatal(err)
	}
	if err := r.run(t, "enable"); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(p.pwProfile, "Cookies"), []byte("x"), 0o600)
	if err := r.run(t, "disable"); err != nil {
		t.Fatal(err)
	}
	if servers := readServers(t, r.mcp); len(servers) != 1 {
		t.Fatalf("servers %v", servers)
	}
	if _, err := os.Stat(filepath.Join(p.pwProfile, "Cookies")); err != nil {
		t.Error("the profile was not kept")
	}
	r.out.Reset()
	if err := r.run(t, "disable"); err != nil || !strings.Contains(r.out.String(), "nothing to remove") {
		t.Fatalf("second disable: %v %s", err, r.out.String())
	}
	if err := r.run(t, "disable", "--remove-profile"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(p.pwProfile); err == nil {
		t.Error("--remove-profile left the profile")
	}
}

// oldBrowserOn lays out a computer set up for the retired runtime.
func oldBrowserOn(t *testing.T, r *fakeBrowserRig, args string) browserPaths {
	t.Helper()
	p := pathsFor(r.state)
	for _, d := range []string{p.oldRuntime, p.oldProfile} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(p.oldRuntime, "cerea-browser.mjs"), []byte("//"), 0o600)
	_ = os.WriteFile(filepath.Join(p.oldProfile, "Cookies"), []byte("login"), 0o600)
	_ = os.WriteFile(filepath.Join(p.oldProfile, "SingletonLock"), []byte("x"), 0o600)
	_ = os.WriteFile(p.oldKey, []byte("k"), 0o600)
	_ = os.WriteFile(p.oldInfo, []byte(`{"node":"/fake/bin/node"}`), 0o600)
	_ = os.WriteFile(r.mcp, []byte(`{"mcpServers":{"notes":{"command":"x"},"cerea-browser":{"command":"/fake/bin/node","args":[`+args+`]}}}`), 0o600)
	return p
}

func TestSetupMovesAComputerFromTheRetiredRuntimeKeepingItsLogins(t *testing.T) {
	r := newBrowserRig(t)
	p := oldBrowserOn(t, r, `"/x/cerea-browser.mjs","--headless"`)
	if err := r.run(t, "setup"); err != nil {
		t.Fatal(err)
	}
	servers := readServers(t, r.mcp)
	if _, ok := servers[legacyBrowserConnectorName]; ok {
		t.Error("cerea-browser is still in mcp.json")
	}
	if _, ok := servers[playwrightConnectorName]; !ok || len(servers) != 2 {
		t.Fatalf("servers %v", servers)
	}
	if !contains(pwEntry(t, r).Args, "--headless") {
		t.Error("the entry lost the old one's headless mode")
	}
	for _, gone := range []string{p.oldRuntime, p.oldProfile, p.oldKey, p.oldInfo} {
		if _, err := os.Stat(gone); err == nil {
			t.Errorf("%s is still there", gone)
		}
	}
	if b, err := os.ReadFile(filepath.Join(p.pwProfile, "Cookies")); err != nil || string(b) != "login" {
		t.Errorf("the logins were not moved: %v", err)
	}
	if _, err := os.Stat(filepath.Join(p.pwProfile, "SingletonLock")); err == nil {
		t.Error("a stale profile lock was carried over")
	}
	// Running it again changes nothing and does not fail.
	if err := r.run(t, "setup"); err != nil {
		t.Fatal(err)
	}
	if got := readServers(t, r.mcp); len(got) != 2 {
		t.Errorf("servers after a second setup: %v", got)
	}
}

func TestSetupDoesNotOverwriteAnExistingPlaywrightProfile(t *testing.T) {
	r := newBrowserRig(t)
	p := oldBrowserOn(t, r, `"/x/cerea-browser.mjs"`)
	_ = os.MkdirAll(p.pwProfile, 0o700)
	_ = os.WriteFile(filepath.Join(p.pwProfile, "Cookies"), []byte("new"), 0o600)
	if err := r.run(t, "setup"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(p.pwProfile, "Cookies")); string(b) != "new" {
		t.Error("the Playwright profile was overwritten")
	}
	if _, err := os.Stat(filepath.Join(p.oldProfile, "Cookies")); err != nil {
		t.Error("the old profile was deleted though it was not moved")
	}
}

func TestSetupMigratesTheDesktopAppsBrowserToTheLauncher(t *testing.T) {
	r := newBrowserRig(t)
	p := pathsFor(r.state)
	cf := filepath.Join(r.state, "endpoint")
	_ = oldBrowserOn(t, r, `"/x/cerea-browser.mjs","--connect-file","`+cf+`"`)
	_ = os.WriteFile(p.oldInfo, []byte(`{"connectFile":"`+cf+`"}`), 0o600)
	r.env.executable = func() (string, error) { return "/opt/cerea/galopin", nil }
	if err := r.run(t, "setup"); err != nil {
		t.Fatal(err)
	}
	e := pwEntry(t, r)
	if e.Command != "/opt/cerea/galopin" || argAfter(e.Args, "--connect-file") != cf {
		t.Errorf("entry %s %v", e.Command, e.Args)
	}
	if _, err := os.Stat(p.oldRuntime); err == nil {
		t.Error("the old runtime is still there")
	}
}

func TestStatusSaysWhenTheRetiredEntryIsStillThere(t *testing.T) {
	r := newBrowserRig(t)
	_ = oldBrowserOn(t, r, `"/x/cerea-browser.mjs"`)
	_ = r.run(t, "status")
	if !strings.Contains(r.out.String(), "retired") {
		t.Errorf("status:\n%s", r.out.String())
	}
}

func (r *fakeBrowserRig) ranChromiumInstall() bool {
	for _, c := range r.calls {
		if len(c.args) >= 2 && c.args[len(c.args)-2] == "install" && c.args[len(c.args)-1] == "chromium" {
			return true
		}
	}
	return false
}
