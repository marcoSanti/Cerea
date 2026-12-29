package main

import (
	"context"
	"testing"
	"time"

	"galopin/internal/backend"
)

// newVibeTwoModelRig offers "mock-model" (the engine's default: the first) and "other-model".
func newVibeTwoModelRig(t *testing.T) *vibeRig {
	t.Helper()
	r := newVibeRig(t)
	if err := r.b.Stop(); err != nil {
		t.Fatal(err)
	}
	if err := writeVibeEngineConfig(r.home, r.creds, []gatewayModel{{ID: "mock-model", ContextWindow: 32000}, {ID: "other-model", ContextWindow: 32000}}); err != nil {
		t.Fatal(err)
	}
	r.start()
	return r
}

// lastModel is the model of the last request the gateway got.
func (r *vibeRig) lastModel() string {
	r.t.Helper()
	log := r.requestLog()
	if len(log) == 0 {
		r.t.Fatal("no model call was made")
	}
	return log[len(log)-1].Model
}

func (r *vibeRig) sessionOn(model string) backend.Session {
	r.t.Helper()
	sess, err := r.b.CreateSession(context.Background(), r.work, backend.CreateSessionOptions{Title: "model", ModelID: model})
	if err != nil {
		r.t.Fatal(err)
	}
	r.turn(sess.ID, "first", backend.DecisionOnce)
	if got := r.lastModel(); sess.ModelID != model || got != model {
		r.t.Fatalf("a new session: says %q, ran on %q, want %q", sess.ModelID, got, model)
	}
	return sess
}

// The engine dying under galopin does not move an open session to the engine's own model.
func TestVibeEngineKeepsTheModelAfterAgentKilled(t *testing.T) {
	r := newVibeTwoModelRig(t)
	sess := r.sessionOn("other-model")
	if n := killVibeAgents(t, r.home); n == 0 {
		t.Skip("could not find the agent process (needs /proc)")
	}
	// A prompt is refused until the supervisor has a new engine up, and one that still reached the
	// dead one ends with an error and no model call: both are sent again.
	before := len(r.requestLog())
	for end := time.Now().Add(90 * time.Second); len(r.requestLog()) == before; time.Sleep(time.Second) {
		if time.Now().After(end) {
			t.Fatal("no prompt reached a model after the engine was killed")
		}
		_ = r.b.Prompt(context.Background(), r.work, sess.ID, backend.Prompt{Text: "second"})
	}
	if got := r.lastModel(); got != "other-model" {
		t.Errorf("after the engine restarted the session ran on %q, want other-model", got)
	}
}

// After galopin restarts, a session that is only listed takes a model before its next prompt, as a
// schedule that reuses it sets one.
func TestVibeEngineSetsTheModelOfAListedSession(t *testing.T) {
	r := newVibeTwoModelRig(t)
	ctx := context.Background()
	sess := r.sessionOn("other-model")
	if err := r.b.Stop(); err != nil {
		t.Fatal(err)
	}
	r.start()
	if _, err := r.b.ListSessions(ctx, r.work); err != nil {
		t.Fatal(err)
	}
	set, err := r.b.SetModel(ctx, r.work, sess.ID, "mock-model")
	if err != nil {
		t.Fatalf("setting the model of a listed session: %v", err)
	}
	r.turn(sess.ID, "second", backend.DecisionOnce)
	if got := r.lastModel(); set.ModelID != "mock-model" || got != "mock-model" {
		t.Errorf("the reused session says %q and ran on %q, want mock-model", set.ModelID, got)
	}
}
