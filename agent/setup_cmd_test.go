package main

import (
	"bytes"
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	backendopencode "galopin/internal/backend/opencode"
)

// setupDir points galopin's install dir at a temp one and returns it.
func setupDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("GALOPIN_INSTALL_DIR", dir)
	return dir
}

// oldDefaultShim writes the shim that 'galopin setup TOOL --default' wrote up to 0.104.0.
func oldDefaultShim(t *testing.T, dir, tool string) string {
	t.Helper()
	shims := filepath.Join(dir, setupShimsDirName)
	if err := os.MkdirAll(shims, 0o755); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(shims, tool)
	if err := os.WriteFile(p, []byte(shimScript(filepath.Join(dir, "galopin"), tool, shims)), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestSetupInstallsALaunchCommandAndIsIdempotent(t *testing.T) {
	dir := setupDir(t)
	var out bytes.Buffer
	if err := setupLaunch(&out, "claude", false); err != nil {
		t.Fatal(err)
	}
	cmd := filepath.Join(dir, "claude-galopin")
	body, err := os.ReadFile(cmd)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(body), " launch claude -- \"$@\"") || !strings.Contains(string(body), setupMarker) {
		t.Errorf("script:\n%s", body)
	}
	if fi, _ := os.Stat(cmd); fi.Mode()&0o111 == 0 {
		t.Errorf("not executable: %v", fi.Mode())
	}
	if _, err := os.Stat(filepath.Join(dir, setupShimsDirName)); err == nil {
		t.Error("a shims directory appeared")
	}
	if strings.Contains(out.String(), "--default") {
		t.Errorf("--default is mentioned although none was used:\n%s", out.String())
	}
	out.Reset()
	if err := setupLaunch(&out, "claude", false); err != nil || !strings.Contains(out.String(), "already in place") {
		t.Errorf("second run: %v\n%s", err, out.String())
	}
}

func TestSetupRefusesToOverwriteAForeignFile(t *testing.T) {
	dir := setupDir(t)
	foreign := filepath.Join(dir, "claude-galopin")
	if err := os.WriteFile(foreign, []byte("#!/bin/sh\necho mine\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	err := setupLaunch(&out, "claude", false)
	if err == nil || !strings.Contains(err.Error(), "not written by galopin") {
		t.Fatalf("err = %v", err)
	}
	if b, _ := os.ReadFile(foreign); !strings.Contains(string(b), "echo mine") {
		t.Errorf("foreign file changed: %q", b)
	}
}

// --default without --desktop is gone: it writes nothing and says what to use. What an
// older galopin left is named by a later setup, and removed by --remove.
func TestSetupDefaultIsGone(t *testing.T) {
	dir := setupDir(t)
	for _, args := range [][]string{{"vibe", "--default"}, {"vibe", "--remove", "--default"}} {
		err := runSetup(args)
		if err == nil || !strings.Contains(err.Error(), "'galopin launch vibe'") || !strings.Contains(err.Error(), "setup vibe --remove") {
			t.Errorf("%v: err = %v", args, err)
		}
	}
	if ents, _ := os.ReadDir(dir); len(ents) != 0 {
		t.Errorf("files appeared: %v", ents)
	}
	shim := oldDefaultShim(t, dir, "vibe")
	var out bytes.Buffer
	if err := setupLaunch(&out, "vibe", false); err != nil || !strings.Contains(out.String(), shim) {
		t.Errorf("the old shim is not named: %v\n%s", err, out.String())
	}
}

func TestSetupRemoveDeletesOnlyWhatSetupCreated(t *testing.T) {
	dir := setupDir(t)
	var out bytes.Buffer
	if err := setupLaunch(&out, "vibe", false); err != nil {
		t.Fatal(err)
	}
	oldDefaultShim(t, dir, "vibe")
	other := filepath.Join(dir, "galopin-shims", "mine")
	if err := os.WriteFile(other, []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := setupLaunch(&out, "vibe", true); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{filepath.Join(dir, "vibe-galopin"), filepath.Join(dir, setupShimsDirName, "vibe")} {
		if _, err := os.Stat(p); err == nil {
			t.Errorf("%s still there", p)
		}
	}
	if _, err := os.Stat(other); err != nil {
		t.Errorf("a foreign file was removed: %v", err)
	}
	// a foreign file under our names is left in place and reported
	if err := os.WriteFile(filepath.Join(dir, "goose-galopin"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := setupLaunch(&out, "goose", true); err == nil {
		t.Error("removed or ignored a foreign file silently")
	}
	if _, err := os.Stat(filepath.Join(dir, "goose-galopin")); err != nil {
		t.Errorf("foreign file removed: %v", err)
	}
	// nothing to remove is not an error
	out.Reset()
	if err := setupLaunch(&out, "opencode", true); err != nil || !strings.Contains(out.String(), "nothing to remove") {
		t.Errorf("%v %q", err, out.String())
	}
}

func TestSetupRemoveDropsAnEmptyShimsDirectory(t *testing.T) {
	dir := setupDir(t)
	var out bytes.Buffer
	oldDefaultShim(t, dir, "claude")
	_ = setupLaunch(&out, "claude", true)
	if _, err := os.Stat(filepath.Join(dir, setupShimsDirName)); err == nil {
		t.Error("empty shims directory left")
	}
}

// The shim runs 'galopin launch TOOL' with the user's arguments, spaces intact.
func TestSetupCommandExecsGalopinLaunch(t *testing.T) {
	dir := setupDir(t)
	rec := filepath.Join(t.TempDir(), "rec")
	fake := filepath.Join(dir, "galopin")
	if err := os.WriteFile(fake, []byte("#!/bin/sh\nprintf '%s|' \"$@\" > "+rec+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := setupLaunch(&out, "claude", false); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{filepath.Join(dir, "claude-galopin")} {
		if err := exec.Command(p, "-p", "hello world").Run(); err != nil {
			t.Fatal(err)
		}
		b, _ := os.ReadFile(rec)
		if string(b) != "launch|claude|--|-p|hello world|" {
			t.Errorf("%s ran galopin with %q", p, b)
		}
	}
}

// launch must not find its own shim when it looks for the real tool.
func TestLaunchPathLeavesOutTheShimsDirectory(t *testing.T) {
	dir := setupDir(t)
	shims := filepath.Join(dir, setupShimsDirName)
	t.Setenv("PATH", shims+string(os.PathListSeparator)+"/usr/bin"+string(os.PathListSeparator)+"/bin")
	stripShimsFromPath()
	if got := os.Getenv("PATH"); got != "/usr/bin:/bin" {
		t.Errorf("PATH = %q", got)
	}
}

func TestSetupDesktopRefusals(t *testing.T) {
	setupDir(t)
	err := setupDesktop("claude", false, false, false, "", "")
	if err == nil || !strings.Contains(err.Error(), "no desktop provider") {
		t.Errorf("claude: %v", err)
	}
	for _, tool := range []string{"opencode", "vibe"} {
		if err := setupDesktop(tool, false, false, false, "", ""); err == nil || !strings.Contains(err.Error(), "not wired") && !strings.Contains(err.Error(), "yet") {
			t.Errorf("%s: %v", tool, err)
		}
	}
}

func TestSetupArgumentChecks(t *testing.T) {
	setupDir(t)
	if err := runSetup([]string{"emacs"}); err == nil || !strings.Contains(err.Error(), "unknown tool") {
		t.Errorf("%v", err)
	}
	if err := runSetup([]string{"claude", "--no-connectors"}); err == nil {
		t.Error("--no-connectors accepted without --desktop")
	}
}

// The shim passes the tool's own flags through: what follows "--" is never
// read as galopin's options, through the REAL launch argument parser.
func TestShimArgumentsReachTheToolThroughLaunchParsing(t *testing.T) {
	dir := setupDir(t)
	rec := filepath.Join(t.TempDir(), "rec")
	if err := os.WriteFile(filepath.Join(dir, "galopin"), []byte("#!/bin/sh\nprintf '%s\\n' \"$@\" > "+rec+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := setupLaunch(&out, "claude", false); err != nil {
		t.Fatal(err)
	}
	if err := exec.Command(filepath.Join(dir, "claude-galopin"), "-p", "hi there", "--model", "X", "--version", "--creds", "mine", "-c").Run(); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(rec)
	argv := strings.Split(strings.TrimSpace(string(b)), "\n")
	if argv[0] != "launch" || argv[1] != "claude" {
		t.Fatalf("argv = %q", argv)
	}
	for _, tool := range []string{"claude", "opencode", "goose", "vibe"} {
		opts, err := parseLaunchArgs(tool, argv[2:])
		if err != nil {
			t.Fatalf("%s: %v (galopin read the tool's flags as its own)", tool, err)
		}
		if got := strings.Join(opts.args, "|"); got != "-p|hi there|--model|X|--version|--creds|mine|-c" {
			t.Errorf("%s: tool args = %q", tool, got)
		}
		if opts.model != "" || opts.credsPath != "" {
			t.Errorf("%s: galopin took the tool's flags: model %q creds %q", tool, opts.model, opts.credsPath)
		}
	}
}

func TestMarkerIsTheSecondLinePrefixOnly(t *testing.T) {
	dir := setupDir(t)
	p := filepath.Join(dir, "claude-galopin")
	// a user's script that merely MENTIONS the marker is not ours
	if err := os.WriteFile(p, []byte("#!/bin/sh\n# mine\necho '"+setupMarker+" claude'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := setupLaunch(&out, "claude", false); err == nil {
		t.Error("overwrote a file that only mentions the marker")
	}
	if err := setupLaunch(&out, "claude", true); err == nil {
		t.Error("removed a file that only mentions the marker")
	}
	if b, _ := os.ReadFile(p); !strings.Contains(string(b), "# mine") {
		t.Errorf("file changed: %q", b)
	}
}

func TestStripShimsHandlesSymlinksAndTheRecordedDirectory(t *testing.T) {
	dir := setupDir(t)
	shims := filepath.Join(dir, setupShimsDirName)
	if err := os.MkdirAll(shims, 0o755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(t.TempDir(), "via-link")
	if err := os.Symlink(shims, link); err != nil {
		t.Fatal(err)
	}
	elsewhere := t.TempDir() // a directory recorded by a shim set up from another install dir
	t.Setenv(shimsDirEnv, elsewhere)
	t.Setenv("PATH", strings.Join([]string{link, elsewhere, "/usr/bin", "/bin"}, string(os.PathListSeparator)))
	stripShimsFromPath()
	if got := os.Getenv("PATH"); got != "/usr/bin:/bin" {
		t.Errorf("PATH = %q", got)
	}
}

// The supervised engine ('galopin run') must resolve the real opencode, never a
// shim, whatever order PATH is in: main() strips the shims directory first.
func TestRunResolvesTheRealOpencodeNotTheShim(t *testing.T) {
	dir := setupDir(t)
	oldDefaultShim(t, dir, "opencode")
	real := t.TempDir()
	if err := os.WriteFile(filepath.Join(real, "opencode"), []byte("#!/bin/sh\necho real\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", t.TempDir()) // no ~/.opencode fallback
	t.Setenv("PATH", filepath.Join(dir, setupShimsDirName)+string(os.PathListSeparator)+real)
	stripShimsFromPath()
	got, err := backendopencode.ResolveBin("opencode")
	if err != nil || got != filepath.Join(real, "opencode") {
		t.Fatalf("resolved %q, %v", got, err)
	}
}

func TestLaunchRefusesToRecurse(t *testing.T) {
	dir := setupDir(t)
	r := newLaunchRig(t, 0, "x")
	var out bytes.Buffer
	if err := setupLaunch(&out, "opencode", false); err != nil {
		t.Fatal(err)
	}
	oldDefaultShim(t, dir, "claude")
	// --claude pointing at the shim itself
	o := r.opts()
	o.claudeBin, o.model = filepath.Join(dir, setupShimsDirName, "claude"), "m"
	if err := launchClaude(context.Background(), o); err == nil || !strings.Contains(err.Error(), "a shim 'galopin setup' wrote") {
		t.Errorf("claude: %v", err)
	}
	o = r.opts()
	o.opencodeBin = filepath.Join(dir, "opencode-galopin")
	if err := launchOpencode(context.Background(), o); err == nil || !strings.Contains(err.Error(), "shim") {
		t.Errorf("opencode: %v", err)
	}
	// a launch inside a launch
	t.Setenv(launchDepthEnv, "1")
	if err := runLaunch([]string{"claude", "--creds", r.creds, "--claude", "/bin/true", "--model", "m"}); err == nil || !strings.Contains(err.Error(), "already inside a 'galopin launch'") {
		t.Errorf("nested launch: %v", err)
	}
}

func TestGooseSetupHelpIsGoosesOwn(t *testing.T) {
	r, w, _ := os.Pipe()
	old := os.Stderr
	os.Stderr = w
	err := runGoose([]string{"setup", "-h"})
	os.Stderr = old
	w.Close()
	b, _ := io.ReadAll(r)
	if err != nil || !strings.Contains(string(b), "galopin goose — use galopin's proxy from your own goose") || !strings.Contains(string(b), "default provider") {
		t.Errorf("err %v\n%s", err, b)
	}
}

func TestRemoveAllWritableClearsReadOnlyDirectories(t *testing.T) {
	root := filepath.Join(t.TempDir(), "vibe-launch-1")
	ro := filepath.Join(root, "plugins", "pkg")
	if err := os.MkdirAll(ro, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ro, "SKILL.md"), []byte("x"), 0o444); err != nil {
		t.Fatal(err)
	}
	for _, d := range []string{ro, filepath.Join(root, "plugins")} {
		if err := os.Chmod(d, 0o555); err != nil {
			t.Fatal(err)
		}
	}
	if err := removeAllWritable(root); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(root); err == nil {
		t.Error("the launch directory is still there")
	}
}
