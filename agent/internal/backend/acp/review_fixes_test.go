package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"galopin/internal/backend"
)

// A load given up may still finish in the agent, which then holds the session with that
// endpoint: it is kept for the session and offered again.
func TestALoadGivenUpKeepsItsMCPEndpoint(t *testing.T) {
	old := loadTimeout
	loadTimeout = 100 * time.Millisecond
	defer func() { loadTimeout = old }()
	var offered []any
	var stall atomic.Bool
	stall.Store(true)
	b, fa := newTestBackendWith(t, true, true)
	fa.hook = func(fa *fakeAgent, id json.RawMessage, m string, p map[string]any) bool {
		if m != "session/load" {
			return false
		}
		offered, _ = p["mcpServers"].([]any)
		if !stall.Load() {
			fa.respond(id, map[string]any{})
		}
		return true
	}
	iss := &fakeIssuer{}
	b.SetMCPIssuer(iss)
	ctx := context.Background()
	if _, err := b.Transcript(ctx, "/w", "s1"); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("first load = %v", err)
	}
	stall.Store(false)
	if _, err := b.Transcript(ctx, "/w", "s1"); err != nil {
		t.Fatal(err)
	}
	if len(iss.minted) != 1 || iss.minted[0].revoked || iss.minted[0].session != "s1" {
		t.Fatalf("minted %d, first %+v", len(iss.minted), iss.minted[0])
	}
	if fmt.Sprint(offered) != fmt.Sprint(mcpEntry(iss.minted[0])) {
		t.Fatalf("offered %v", offered)
	}
}

// A slow preview is waited for by another preview and by a rollback; a running rollback
// still answers busy.
func TestARewindWaitsForARunningPreview(t *testing.T) {
	b, fa := newTestBackendCfg(t, false, func(c *Config) { c.Rewind = true })
	held := make(chan json.RawMessage, 8)
	hold := "_rewind/preview"
	fa.hook = func(fa *fakeAgent, id json.RawMessage, method string, p map[string]any) bool {
		if method == hold {
			hold = ""
			held <- id
			return true
		}
		switch method {
		case "_rewind/preview":
			fa.respond(id, map[string]any{"paths": []any{}})
		case "_rewind/to":
			fa.respond(id, map[string]any{})
		default:
			return false
		}
		return true
	}
	ctx := context.Background()
	dir := t.TempDir()
	sess, _ := b.CreateSession(ctx, dir, backend.CreateSessionOptions{})
	events, _ := b.Subscribe(ctx)
	runTurnIn(t, b, fa, events, dir, sess.ID, "one", "e1")
	user := userIDsIn(t, b, dir, sess.ID)[0]

	preview := func(ctx context.Context) chan error {
		c := make(chan error, 1)
		go func() { _, err := b.RevertPreview(ctx, dir, sess.ID, user); c <- err }()
		return c
	}
	waiting := func(c chan error) {
		t.Helper()
		select {
		case err := <-c:
			t.Fatalf("did not wait: %v", err)
		case <-time.After(100 * time.Millisecond):
		}
	}
	first := preview(ctx)
	id := <-held
	second := preview(ctx)
	waiting(second)
	short, cancel := context.WithTimeout(ctx, 10*time.Millisecond)
	defer cancel()
	if err := <-preview(short); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a wait past its deadline = %v", err)
	}
	reverted := make(chan error, 1)
	go func() { reverted <- b.Revert(ctx, dir, sess.ID, user) }()
	waiting(reverted)
	fa.respond(id, map[string]any{"paths": []any{}})
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	// The second preview and the rollback run one after the other, in either order. A
	// rollback that goes first answers the preview busy (or the message is gone by then).
	secondErr, revertErr := <-second, <-reverted
	if errors.Is(revertErr, backend.ErrSessionBusy) {
		t.Fatalf("the rollback = %v (second preview %v)", revertErr, secondErr)
	}

	runTurnIn(t, b, fa, events, dir, sess.ID, "two", "e2")
	user = userIDsIn(t, b, dir, sess.ID)[0]
	hold = "_rewind/to"
	go func() { reverted <- b.Revert(ctx, dir, sess.ID, user) }()
	id = <-held
	if err := <-preview(ctx); !errors.Is(err, backend.ErrSessionBusy) {
		t.Fatalf("a preview during a rollback = %v", err)
	}
	fa.respond(id, map[string]any{})
	if err := <-reverted; err != nil {
		t.Fatal(err)
	}
}

// A kept level the model does not offer is kept, but not reported as the session's.
func TestAKeptEffortTheModelDoesNotOfferIsNotReported(t *testing.T) {
	ta := &thinkingAgent{thinking: "off", model: "m2"}
	levels := map[string][]string{"m2": {"low", "high"}}
	b := newEffortBackendWith(t, ta, levels)
	ctx := context.Background()
	b.reg.efforts = &effortStore{levels: map[string]string{"listed": "high"}, logf: t.Logf}
	reported := func(id string) string {
		t.Helper()
		s, err := b.GetSession(ctx, "/w", id)
		if err != nil {
			t.Fatal(err)
		}
		return s.Effort
	}
	b.reg.getOrCreate("listed", "/w")
	if got := reported("listed"); got != "high" {
		t.Fatalf("before the model is known: %q", got)
	}
	s, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.SetEffort(ctx, "/w", s.ID, "high"); err != nil {
		t.Fatal(err)
	}
	levels["m2"] = []string{"low"}
	if got := reported(s.ID); got != "" {
		t.Fatalf("on a model without that level: %q", got)
	}
	levels["m2"] = []string{"low", "high"}
	if got := reported(s.ID); got != "high" {
		t.Fatalf("offered again: %q", got)
	}
}
