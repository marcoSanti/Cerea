package main

import (
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func script(t *testing.T, path, body string) string {
	t.Helper()
	writeFile(t, path, "#!/bin/sh\n"+body+"\n")
	if err := os.Chmod(path, 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// pressly/goose, a database tool, is also "goose": it is neither counted nor run.
func TestAnotherProgramCalledGooseIsNotTheAgent(t *testing.T) {
	saved := userBinDirs
	t.Cleanup(func() { userBinDirs = saved })
	path, other := t.TempDir(), t.TempDir()
	t.Setenv("PATH", path+":/usr/bin:/bin")
	t.Setenv(gooseEnvOverride, "")
	userBinDirs = func() []string { return []string{other} }
	script(t, filepath.Join(path, "goose"), `echo "Usage: goose [OPTIONS] DRIVER DBSTRING COMMAND"`)
	if f, ok := findAgent(engineGoose); ok {
		t.Fatalf("found %v", f.cmd)
	}
	real := script(t, filepath.Join(other, "goose"), `[ "$1 $2" = "acp --help" ] && echo "Run goose as an ACP agent server on stdio"`)
	if f, ok := findAgent(engineGoose); !ok || f.cmd[0] != real || !f.own {
		t.Errorf("found %v %v, want %s", f.cmd, ok, real)
	}
}

// The pairing's agent ran before galopin looked at versions; a discovered one
// that old does not.
func TestAnOldPairedAgentStillRuns(t *testing.T) {
	bin := script(t, filepath.Join(t.TempDir(), "goose"), `echo 1.0.0`)
	f := agentFound{engine: engineGoose, cmd: []string{bin, "acp"}, own: true}
	s := &agentStarter{paired: engineOpencode, credsPath: filepath.Join(t.TempDir(), "c.json")}
	if _, _, detail, err := s.start(context.Background(), f); err == nil || detail == "" {
		t.Errorf("discovered and too old: %q %v", detail, err)
	}
	s.paired = engineGoose
	ran := false
	s.configured = func(context.Context, agentFound) (runningBackend, error) { ran = true; return fakeAgent("goose"), nil }
	_, version, detail, err := s.start(context.Background(), f)
	if err != nil || !ran || version != "1.0.0" || detail == "" {
		t.Errorf("paired and too old: ran=%v %q %q %v", ran, version, detail, err)
	}
}

// With no agent at first, one that appears is started.
func TestWaitFirstPicksUpALaterInstall(t *testing.T) {
	saved := agentsLookEvery
	agentsLookEvery = 10 * time.Millisecond
	t.Cleanup(func() { agentsLookEvery = saved })
	h, _ := fakeHost(t, engineOpencode, nil, nil)
	if h.boot(context.Background()) != nil {
		t.Fatal("something started")
	}
	var installed atomic.Bool
	h.find = func(engine string) (agentFound, bool) {
		ok := installed.Load() && engine == engineOpencode
		return agentFound{engine: engine, cmd: []string{engine}}, ok
	}
	time.AfterFunc(50*time.Millisecond, func() { installed.Store(true) })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if b := h.waitFirst(ctx, ctx); b == nil || b.ID() != engineOpencode {
		t.Fatalf("waitFirst = %v", b)
	}
}

// A discovered goose never gets the user's store; one linked by an earlier
// pairing keeps it; one with a store of its own keeps that, paired or not.
func TestGooseSessionStores(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	t.Setenv("GOOSE_PATH_ROOT", "")
	own := t.TempDir()
	if err := keepOwnGooseSessions(own); err != nil {
		t.Fatal(err)
	}
	if err := linkGooseSessions(own); err != nil { // paired with it later
		t.Fatal(err)
	}
	if fi, err := os.Lstat(filepath.Join(own, "data", "sessions")); err != nil || !fi.IsDir() {
		t.Errorf("own store: %v %v", fi, err)
	}
	if _, err := os.Stat(filepath.Join(home, "data", "goose")); err == nil {
		t.Error("the user's store was made")
	}
	shared := t.TempDir()
	if err := os.MkdirAll(filepath.Join(shared, "data"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := linkGooseSessions(shared); err != nil {
		t.Fatal(err)
	}
	if err := keepOwnGooseSessions(shared); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Readlink(filepath.Join(shared, "data", "sessions")); err != nil {
		t.Errorf("an earlier pairing's link was not kept: %v", err)
	}
}

func TestOpencodeDatabase(t *testing.T) {
	state := t.TempDir()
	if got := opencodeDB(state, false); got != "" {
		t.Errorf("the pairing's opencode: %q, want the user's", got)
	}
	path := opencodeDB(state, true)
	writeFile(t, path, "")
	if got := opencodeDB(state, false); got != path {
		t.Errorf("after it has one: %q, want %q", got, path)
	}
}
