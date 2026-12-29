package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"galopin/internal/backend"
	"galopin/internal/mockllm"
	"galopin/internal/policy"
	"galopin/internal/sessions"
	"galopin/internal/workspaces"
)

// Answers to session_send on the engines that speak ACP: they announce the
// user's message only, never the reply's, and queue instead of steering.

func TestVibeEngineAnswersAnotherSession(t *testing.T) {
	r := newVibeRig(t)
	answersOnACP(t, r.work, r.scenario, func(restart bool) runningBackend {
		if restart {
			if err := r.b.Stop(); err != nil {
				t.Fatal(err)
			}
			r.start()
		}
		return r.b
	})
}

func TestGooseEngineAnswersAnotherSession(t *testing.T) {
	r := newGooseRig(t)
	answersOnACP(t, r.work, r.scenario, func(restart bool) runningBackend {
		if restart {
			r.restart()
		}
		return r.b
	})
}

func answersOnACP(t *testing.T, work string, scenario func(mockllm.Scenario), engine func(restart bool) runningBackend) {
	stateDir := t.TempDir()
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	reg, err := workspaces.Load(filepath.Join(stateDir, "workspaces.json"))
	if err != nil {
		t.Fatal(err)
	}
	ws, err := reg.Create("ws", work, nil)
	if err != nil {
		t.Fatal(err)
	}
	var (
		b   runningBackend
		mc  *machine
		hub *itHub
		// crashed: what the old process saw of its engine's end was not saved.
		crashed bool
	)
	saved := filepath.Join(stateDir, reportsFileName)
	// up is galopin starting over the engine, with the state it left.
	up := func(restart bool) {
		before, _ := os.ReadFile(saved)
		b = engine(restart)
		if crashed {
			time.Sleep(300 * time.Millisecond) // the old one's last events
			if err := os.WriteFile(saved, before, 0o600); err != nil {
				t.Fatal(err)
			}
		} else if restart {
			// The old galopin is not another process here: let it save what it saw of its
			// engine's end, as one that stops does, before the new one reads the file.
			for end := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
				if now, _ := os.ReadFile(saved); strings.Contains(string(now), "The agent process restarted") {
					break
				}
				if time.Now().After(end) {
					t.Fatal("the old galopin saved no word of its engine's end")
				}
			}
		}
		mat := sessions.New(b, policy.Default())
		if err := mat.Start(ctx); err != nil {
			t.Fatal(err)
		}
		mc = newMachine(reg, b, mat, policy.Default())
		mc.agentTools.attachState(stateDir)
		hub = &itHub{t: t, mc: mc}
		go hub.run(mat)
	}
	up(false)

	const firstWords = "good morning"
	op := func(t *testing.T, name string, args map[string]any) {
		t.Helper()
		raw, _ := json.Marshal(args)
		if _, operr := mc.Handle(ctx, name, raw); operr != nil {
			t.Fatalf("%s: %+v", name, operr)
		}
	}
	// session makes one that has had a turn, as every sender has: the engines
	// do not list an empty one.
	session := func(t *testing.T, title string) backend.Session {
		t.Helper()
		s, err := b.CreateSession(ctx, ws.Path, backend.CreateSessionOptions{Title: title})
		if err != nil {
			t.Fatal(err)
		}
		mc.trackSession(ws, s)
		op(t, "session.setPermissionMode", map[string]any{"sessionId": s.ID, "mode": "allow"})
		mark := hub.mark()
		if err := b.Prompt(ctx, ws.Path, s.ID, backend.Prompt{Text: firstWords}); err != nil {
			t.Fatal(err)
		}
		hub.waitIdle(t, mark, s.ID)
		return s
	}
	send := func(t *testing.T, from, to backend.Session, text string) {
		t.Helper()
		args, _ := json.Marshal(map[string]any{"target": to.ID, "text": text})
		out, err := mc.agentTools.dispatch(ctx, backend.ToolCall{Tool: "session_send", SessionID: from.ID, CallID: "call_" + text, Args: args})
		if err != nil || !strings.Contains(out, `"answerComesBack":true`) {
			t.Fatalf("send %q = %s, %v", text, out, err)
		}
	}
	// told is what galopin said to a session, one entry per message.
	told := func(id string) (out []string) {
		seen := map[string]bool{}
		for _, e := range hub.since(0) {
			if p := e.Event.Part; e.SessionID == id && p != nil && p.Role == "user" && p.Type == backend.PartText && p.Text != firstWords && !seen[p.ID] {
				seen[p.ID] = true
				out = append(out, p.Text)
			}
		}
		return out
	}
	wantTold := func(t *testing.T, s backend.Session, want string) {
		t.Helper()
		for end := time.Now().Add(time.Minute); len(told(s.ID)) == 0 && time.Now().Before(end); {
			time.Sleep(100 * time.Millisecond)
		}
		time.Sleep(500 * time.Millisecond) // a second one would follow at once
		if got := told(s.ID); len(got) != 1 || !strings.Contains(got[0], want) {
			t.Errorf("%s was told %q, want one message with %q", s.Title, got, want)
		}
	}
	says := func(text string) mockllm.Scenario {
		return mockllm.Scenario{Content: []string{text}, FinishReason: "stop"}
	}
	slow := mockllm.Scenario{Content: []string{"the ", "earlier ", "turn"}, ChunkDelayMs: 1000, FinishReason: "stop"}
	scenario(mockllm.Scenario{Content: []string{"noted"}, FinishReason: "stop", Routes: []mockllm.Route{
		{LastUser: "ask-one", Scenario: says("reply-one")},
		{LastUser: "ask-two", Scenario: says("reply-two")},
		{LastUser: "ask-three", Scenario: says("reply-three")},
		{LastUser: "ask-fail", Scenario: mockllm.Scenario{Status: 400, Body: `{"error":{"message":"no such luck","type":"invalid_request_error"}}`}},
		{LastUser: "hold-on", Scenario: slow},
	}})
	hold := func(t *testing.T, s backend.Session) {
		t.Helper()
		mark := hub.mark()
		if err := b.Prompt(ctx, ws.Path, s.ID, backend.Prompt{Text: "hold-on"}); err != nil {
			t.Fatal(err)
		}
		hub.wait(t, mark, time.Minute, "the turn to run", func(e sessions.Envelope) bool {
			return e.SessionID == s.ID && e.Event.Kind == backend.EventStatus && e.Event.Status == backend.StatusBusy
		})
	}

	t.Run("an idle session, twice", func(t *testing.T) {
		peer, one, two := session(t, "peer"), session(t, "one"), session(t, "two")
		send(t, one, peer, "ask-one")
		wantTold(t, one, "reply-one")
		send(t, two, peer, "ask-two")
		wantTold(t, two, "reply-two")
	})
	t.Run("two messages queued behind one turn", func(t *testing.T) {
		peer, one, two := session(t, "peer"), session(t, "one"), session(t, "two")
		hold(t, peer)
		send(t, one, peer, "ask-one")
		send(t, two, peer, "ask-two")
		wantTold(t, one, "reply-one")
		wantTold(t, two, "reply-two")
	})
	t.Run("a withdrawn message", func(t *testing.T) {
		peer, one, two := session(t, "peer"), session(t, "one"), session(t, "two")
		hold(t, peer)
		mark := hub.mark()
		send(t, one, peer, "ask-one")
		send(t, two, peer, "ask-two")
		q := hub.wait(t, mark, time.Minute, "the queue", func(e sessions.Envelope) bool {
			return e.SessionID == peer.ID && e.Event.Kind == backend.EventQueue && len(e.Event.Queued) == 2
		})
		op(t, "session.dequeue", map[string]any{"sessionId": peer.ID, "id": q.Event.Queued[0].ID})
		wantTold(t, one, "withdrawn before it was read")
		wantTold(t, two, "reply-two")
	})
	t.Run("a failed turn", func(t *testing.T) {
		peer, one := session(t, "peer"), session(t, "one")
		send(t, one, peer, "ask-fail")
		wantTold(t, one, "failed before it answered")
	})
	for name, want := range map[string]string{
		"galopin stops":   "failed before it answered: The agent process restarted",
		"galopin crashes": "was cut short by a restart before it answered",
	} {
		t.Run(name+" in the middle of the turn", func(t *testing.T) {
			peer, one, two := session(t, "peer"), session(t, "one"), session(t, "two")
			send(t, one, peer, "ask-three")
			wantTold(t, one, "reply-three")
			mark := hub.mark()
			send(t, two, peer, "hold-on")
			hub.wait(t, mark, time.Minute, "the turn to run", func(e sessions.Envelope) bool {
				return e.SessionID == peer.ID && e.Event.Kind == backend.EventStatus && e.Event.Status == backend.StatusBusy
			})
			crashed = name == "galopin crashes"
			up(true)
			mc.trackSession(ws, peer)
			mc.trackSession(ws, two)
			mc.agentTools.recover(ctx)
			wantTold(t, two, want)
		})
	}
}
