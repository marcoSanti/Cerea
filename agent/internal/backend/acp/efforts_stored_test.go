package acp

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"galopin/internal/backend"
)

// The chosen level is kept on disk: a new backend lists it, opening the session does not
// forget it over an incomplete model list, and Default, a model change and a delete do.
func TestChosenEffortIsKept(t *testing.T) {
	path := filepath.Join(t.TempDir(), "efforts.json")
	levels := map[string][]string{"m2": {"low", "high"}}
	start := func(efforts map[string][]string) *Backend {
		ta := &thinkingAgent{thinking: "off", model: "m2"}
		b, fa := newTestBackendCfg(t, false, func(c *Config) {
			c.Efforts, c.EffortDefault, c.EffortsPath, c.DeleteExtension = true, "off", path, true
			c.ModelEfforts = func() map[string][]string { return efforts }
		})
		fa.hook = ta.hook
		return b
	}
	ctx := context.Background()
	b := start(levels)
	s, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
	if err != nil {
		t.Fatal(err)
	}
	set := func(b *Backend, level string) {
		t.Helper()
		if _, err := b.SetEffort(ctx, "/w", s.ID, level); err != nil {
			t.Fatal(err)
		}
	}
	stored := func(want string) {
		t.Helper()
		if got := start(levels).reg.getOrCreate(s.ID, "/w").toSession("acp").Effort; got != want {
			t.Fatalf("stored effort = %q, want %q", got, want)
		}
	}
	set(b, "high")
	stored("high")
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("file: %v %v", info, err)
	}

	// no model list yet: opening keeps the choice
	late := start(map[string][]string{})
	st := late.reg.getOrCreate(s.ID, "/w")
	if err := late.openSession(ctx, "/w", st, false); err != nil {
		t.Fatal(err)
	}
	stored("high")

	set(b, "")
	stored("")
	set(b, "high")
	if _, err := b.SetModel(ctx, "/w", s.ID, "m1"); err != nil {
		t.Fatal(err)
	}
	stored("")
	if _, err := b.SetModel(ctx, "/w", s.ID, "m2"); err != nil {
		t.Fatal(err)
	}
	set(b, "low")
	if err := b.DeleteSession(ctx, "/w", s.ID); err != nil {
		t.Fatal(err)
	}
	stored("")

	// an id given out again starts clean
	b.reg.efforts.set("reused", "high")
	st = b.reg.getOrCreate("reused", "/w")
	b.startClean("reused")
	if st.effort != "" || b.reg.efforts.get("reused") != "" {
		t.Fatal("a reused id kept the old level")
	}

	// a corrupt file is not fatal, and a failed write does not fail the choice
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	stored("")
	path = filepath.Join(path, "not-a-dir")
	b = start(levels)
	if s, err = b.CreateSession(ctx, "/w", backend.CreateSessionOptions{}); err != nil {
		t.Fatal(err)
	}
	if got, err := b.SetEffort(ctx, "/w", s.ID, "high"); err != nil || got.Effort != "high" {
		t.Fatalf("SetEffort with an unwritable file: %v %+v", err, got)
	}
}
