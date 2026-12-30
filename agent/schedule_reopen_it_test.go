package main

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"galopin/internal/backend"
	"galopin/internal/policy"
	"galopin/internal/sessions"
	"galopin/internal/workspaces"
)

// A scheduled run that reuses a session sends the mode, the model and the permission step the
// schedule editor saved, each before the prompt. All of them must work on a session that is only
// listed because galopin restarted.

func TestVibeEngineRunsAScheduleInAListedSession(t *testing.T) {
	r := newVibeTwoModelRig(t)
	schedulesReuseSessions(t, r.work, "ask", "other-model", func() runningBackend { return r.b },
		func() {
			if err := r.b.Stop(); err != nil {
				t.Fatal(err)
			}
			r.start()
		},
		func(id string) { r.turn(id, "good morning", backend.DecisionOnce) }, r.lastModel)
}

func TestGooseEngineRunsAScheduleInAListedSession(t *testing.T) {
	r := newGooseRig(t)
	schedulesReuseSessions(t, r.work, "approve", "mock-model", func() runningBackend { return r.b },
		func() { r.restart() },
		func(id string) { r.turn(id, "good morning", backend.DecisionOnce) }, nil)
}

func schedulesReuseSessions(t *testing.T, work, usualMode, model string, b func() runningBackend, restart func(), turn func(sessionID string), ran func() string) {
	t.Helper()
	ctx := context.Background()
	// What the editor saves for each step on an engine without custom agents (ScheduleEditor.svelte).
	steps := []struct {
		name, mode, permission string
		auto                   map[string]string
	}{
		{name: "Plan", mode: "plan", permission: "deny"},
		{name: "Ask", mode: usualMode, permission: "ask"},
		{name: "Auto", mode: usualMode, permission: "ask", auto: map[string]string{"edit": "allow"}},
		{name: "Ask, engine modes unknown", mode: "build", permission: "ask"},
	}
	ids := make([]string, len(steps))
	for i, s := range steps {
		sess, err := b().CreateSession(ctx, work, backend.CreateSessionOptions{Title: s.name})
		if err != nil {
			t.Fatal(err)
		}
		ids[i] = sess.ID
		turn(sess.ID) // the engines do not list an empty session
	}
	for i, s := range steps {
		t.Run(s.name, func(t *testing.T) {
			restart() // each step meets an engine that holds no session
			reg, err := workspaces.Load(filepath.Join(t.TempDir(), "workspaces.json"))
			if err != nil {
				t.Fatal(err)
			}
			ws, err := reg.Create("ws", work, nil)
			if err != nil {
				t.Fatal(err)
			}
			mctx, cancel := context.WithCancel(ctx)
			defer cancel()
			mat := sessions.New(b(), policy.Default())
			if err := mat.Start(mctx); err != nil {
				t.Fatal(err)
			}
			mc := newMachine(reg, b(), mat, policy.Default())
			hub := &itHub{t: t, mc: mc} // reads the engine's events, which have one reader
			go hub.run(mat)
			op := func(name string, args map[string]any) backend.Session {
				t.Helper()
				raw, _ := json.Marshal(args)
				out, operr := mc.Handle(mctx, name, raw)
				if operr != nil {
					t.Fatalf("%s %s: %+v", name, raw, operr)
				}
				var res struct{ Session backend.Session }
				j, _ := json.Marshal(out)
				_ = json.Unmarshal(j, &res)
				return res.Session
			}
			op("session.list", map[string]any{"workspaceId": ws.ID})
			sess := op("session.get", map[string]any{"sessionId": ids[i]})
			if sess.ModeID != s.mode {
				op("session.setMode", map[string]any{"sessionId": ids[i], "modeId": s.mode})
			}
			if got := op("session.setModel", map[string]any{"sessionId": ids[i], "modelId": model}); got.ModelID != model {
				t.Errorf("model = %q, want %q", got.ModelID, model)
			}
			perm := map[string]any{"sessionId": ids[i], "mode": s.permission}
			if s.auto != nil {
				perm["autoClasses"] = s.auto
			}
			op("session.setPermissionMode", perm)
			mark := hub.mark()
			op("session.prompt", map[string]any{"sessionId": ids[i], "text": "good evening"})
			hub.wait(t, mark, 90*time.Second, "the answer", func(e sessions.Envelope) bool {
				p := e.Event.Part
				return e.SessionID == ids[i] && p != nil && p.Role == "assistant" && p.Type == backend.PartText
			})
			hub.waitIdle(t, mark, ids[i])
			if ran != nil {
				if got := ran(); got != model {
					t.Errorf("the run was on %q, want %q", got, model)
				}
			}
		})
	}
}
