package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"galopin/internal/backend"
	"galopin/internal/decide"
)

func TestCommandFileRefsAreCheckedWhereTheyLead(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	back := &commandingBackend{}
	mc := newTestMachine(t, back)
	repo := t.TempDir()
	dir := filepath.Join(repo, "sub")
	state := filepath.Join(home, ".config", "galopin")
	for _, d := range []string{dir, filepath.Join(repo, ".git"), filepath.Join(home, ".ssh"), state} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{
		filepath.Join(dir, ".env"), filepath.Join(dir, "notes.txt"), filepath.Join(home, "plain.txt"),
		filepath.Join(home, ".ssh", "config"), filepath.Join(state, "credentials.json"),
	} {
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	refused := []string{
		"~/.ssh/config", filepath.Join(home, ".ssh", "config"),
		"~/.config/galopin/credentials.json", filepath.Join(state, "credentials.json"),
	}
	if runtime.GOOS != "windows" {
		for name, to := range map[string]string{
			filepath.Join(dir, "settings.txt"):   ".env",
			filepath.Join(dir, "hosts.txt"):      filepath.Join(home, ".ssh", "config"),
			filepath.Join(dir, "account.json"):   filepath.Join(state, "credentials.json"),
			filepath.Join(repo, "from-root.txt"): filepath.Join(dir, ".env"),
		} {
			if err := os.Symlink(to, name); err != nil {
				t.Fatal(err)
			}
		}
		refused = append(refused, "settings.txt", "hosts.txt", "account.json", "from-root.txt")
	}
	mc.protected = decide.NewProtected(home, state)
	mc.ownPaths = ownPaths(state, filepath.Join(state, "credentials.json"), filepath.Join(state, "mcp.json"))
	w, err := mc.workspaces.Create("ws", dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	mc.trackSession(w, backend.Session{ID: "s1"})

	run := func(ref string) string {
		shell := false
		back.commands = []backend.Command{{Name: "c", Source: backend.SourceCommand, Shell: &shell, FileRefs: []string{ref}}}
		_, operr := mc.Handle(context.Background(), "session.command", mustJSONArgs(t, map[string]any{"sessionId": "s1", "name": "c"}))
		if operr != nil {
			return operr.Code
		}
		return ""
	}
	for _, ref := range refused {
		if code := run(ref); code != "forbidden" {
			t.Errorf("@%s = %q, want forbidden", ref, code)
		}
	}
	for _, ref := range []string{"notes.txt", "~/plain.txt", "build"} {
		if code := run(ref); code != "" {
			t.Errorf("@%s = %q, want a run", ref, code)
		}
	}
}
