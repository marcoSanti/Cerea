package acp

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"galopin/internal/backend"
	"galopin/internal/permrules"
)

// gooseLike advertises modes with neither "plan" nor "build".
func gooseLike(ids ...string) func(*fakeAgent) {
	return func(fa *fakeAgent) {
		fa.hook = func(fa *fakeAgent, id json.RawMessage, method string, p map[string]any) bool {
			if method != "session/new" {
				return false
			}
			var avail []any
			for _, m := range ids {
				avail = append(avail, map[string]any{"id": m, "name": m})
			}
			fa.respond(id, map[string]any{"sessionId": "s1", "modes": map[string]any{"currentModeId": ids[0], "availableModes": avail}})
			return true
		}
	}
}

func TestModeWordsAreNotSentToAnEngineWithoutThem(t *testing.T) {
	for _, word := range []string{"plan", "build"} {
		var logs []string
		b, fa := newTestBackendCfg(t, false, func(c *Config) {
			c.Logf = func(f string, a ...any) { logs = append(logs, f) }
		}, gooseLike("approve", "chat"))
		ctx := context.Background()
		sess, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{ModeID: word})
		if err != nil {
			t.Fatal(err)
		}
		if sess.ModeID != "approve" || len(fa.called("session/set_mode")) != 0 {
			t.Errorf("%s: mode %q, set_mode %v", word, sess.ModeID, fa.called("session/set_mode"))
		}
		for _, l := range logs {
			if strings.Contains(l, "setting initial mode") {
				t.Errorf("%s: an error was logged: %s", word, l)
			}
		}
		if lacks, err := b.LacksMode(ctx, "/w", sess.ID, word); err != nil || !lacks {
			t.Errorf("LacksMode(%s) = %v, %v", word, lacks, err)
		}
	}
}

func TestAnEngineWithAPlanModeOfItsOwnKeepsIt(t *testing.T) {
	b, fa := newTestBackendCfg(t, false, func(*Config) {}, gooseLike("default", "plan"))
	ctx := context.Background()
	sess, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{ModeID: "plan"})
	if err != nil {
		t.Fatal(err)
	}
	if sess.ModeID != "plan" || len(fa.called("session/set_mode")) != 1 {
		t.Errorf("mode %q, set_mode %v", sess.ModeID, fa.called("session/set_mode"))
	}
	if lacks, _ := b.LacksMode(ctx, "/w", sess.ID, "plan"); lacks {
		t.Error("LacksMode(plan) on an engine that has it")
	}
}

func TestPlanIsKeptAcrossARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "plan.json")
	cfg := func(c *Config) { c.PlanPath = path }
	b, _ := newTestBackendCfg(t, false, cfg)
	ctx := context.Background()
	set := func(b *Backend, id string, m permrules.Action) {
		if err := b.SetPermissionMode(ctx, "/w", id, m); err != nil {
			t.Fatal(err)
		}
	}
	set(b, "planned", permrules.Deny)
	set(b, "allowed", permrules.Allow)
	set(b, "left", permrules.Deny)
	set(b, "left", permrules.Ask)
	set(b, "auto", permrules.Deny)
	if err := b.SetAuto(ctx, "/w", "auto", map[string]string{}); err != nil {
		t.Fatal(err)
	}
	after, _ := newTestBackendCfg(t, false, cfg)
	for id, want := range map[string]permrules.Action{"planned": permrules.Deny, "allowed": permrules.Ask, "left": permrules.Ask, "auto": permrules.Ask} {
		if got := after.PermissionMode(id); got != want {
			t.Errorf("after a restart %s is %s, want %s", id, got, want)
		}
	}
	// a new session under the same id is not on the old one's Plan
	after.startClean("planned")
	again, _ := newTestBackendCfg(t, false, cfg)
	if got := again.PermissionMode("planned"); got != permrules.Ask {
		t.Errorf("a reused id is %s", got)
	}
}

func TestPlanThatCannotBeKeptIsAnError(t *testing.T) {
	// a directory where the file goes: the write cannot replace it
	path := t.TempDir()
	b, _ := newTestBackendCfg(t, false, func(c *Config) { c.PlanPath = path })
	ctx := context.Background()
	if err := b.SetPermissionMode(ctx, "/w", "s", permrules.Deny); err == nil {
		t.Fatal("Plan was reported kept though it could not be written")
	}
	if err := b.SetPermissionMode(ctx, "/w", "s", permrules.Ask); err == nil {
		t.Fatal("leaving Plan was reported kept though it could not be written")
	}
	if got := b.PermissionMode("s"); got != permrules.Deny {
		t.Errorf("a failed write left the session on %s, want deny", got)
	}
}

// failedTurn runs a turn the agent answers with answer, and returns its events.
func failedTurn(t *testing.T, b *Backend, fa *fakeAgent, events <-chan backend.BackendEvent, id string, answer func(pr fakePromptReq)) []backend.Event {
	t.Helper()
	if err := b.Prompt(context.Background(), "/w", id, backend.Prompt{Text: "go"}); err != nil {
		t.Fatal(err)
	}
	select {
	case pr := <-fa.promptReqs:
		answer(pr)
	case <-time.After(5 * time.Second):
		t.Fatal("no session/prompt")
	}
	return drainEvents(t, events, id, 5*time.Second, isIdle)
}

func TestAFailedTurnStaysInTheTranscript(t *testing.T) {
	for _, c := range []struct {
		name   string
		answer func(fa *fakeAgent, pr fakePromptReq)
		want   string
	}{
		{"rpc error", func(fa *fakeAgent, pr fakePromptReq) {
			_ = fa.conn.respond(pr.id, nil, &rpcError{Code: -32000, Message: "the provider said no"})
		}, "the provider said no"},
		{"stop reason", func(fa *fakeAgent, pr fakePromptReq) {
			fa.respond(pr.id, map[string]any{"stopReason": "max_tokens"})
		}, stopReasonError("max_tokens")},
	} {
		t.Run(c.name, func(t *testing.T) {
			b, fa := newTestBackend(t)
			ctx := context.Background()
			sess, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
			if err != nil {
				t.Fatal(err)
			}
			events, _ := b.Subscribe(ctx)
			evs := failedTurn(t, b, fa, events, sess.ID, func(pr fakePromptReq) { c.answer(fa, pr) })
			var order []string
			var failed *backend.Message
			for _, e := range evs {
				if e.Kind == backend.EventMessage && e.Message.Role == "assistant" {
					failed = e.Message
					order = append(order, "message")
				}
				if e.Kind == backend.EventError {
					order = append(order, "error")
				}
			}
			if strings.Join(order, ",") != "message,error" {
				t.Fatalf("events = %v (%+v)", order, evs)
			}
			if failed.Error != c.want || failed.CompletedAt == nil {
				t.Errorf("message = %+v", failed)
			}
			tr, _ := b.Transcript(ctx, "/w", sess.ID)
			last := tr.Messages[len(tr.Messages)-1].Message
			if tr.Status != backend.StatusError || last.Error != c.want || last.Role != "assistant" {
				t.Errorf("transcript status %s, last %+v", tr.Status, last)
			}

			// a later turn that works does not carry it
			failedTurn(t, b, fa, events, sess.ID, func(pr fakePromptReq) {
				fa.update(pr.sessionID, map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": "fine"}})
				fa.respond(pr.id, map[string]any{"stopReason": "end_turn"})
			})
			tr, _ = b.Transcript(ctx, "/w", sess.ID)
			last = tr.Messages[len(tr.Messages)-1].Message
			if tr.Status != backend.StatusIdle || last.Error != "" {
				t.Errorf("after a good turn: status %s, last %+v", tr.Status, last)
			}
		})
	}
}

func TestACancelledTurnCarriesNoError(t *testing.T) {
	b, fa := newTestBackend(t)
	ctx := context.Background()
	sess, _ := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
	events, _ := b.Subscribe(ctx)
	evs := failedTurn(t, b, fa, events, sess.ID, func(pr fakePromptReq) {
		_ = fa.conn.respond(pr.id, nil, &rpcError{Code: errRequestCancelled, Message: "cancelled"})
	})
	for _, e := range evs {
		if e.Kind == backend.EventError || e.Kind == backend.EventMessage && e.Message.Error != "" {
			t.Errorf("a cancel produced %+v", e)
		}
	}
	if tr, _ := b.Transcript(ctx, "/w", sess.ID); tr.Status != backend.StatusIdle {
		t.Errorf("status %s", tr.Status)
	}
}

func TestAQueuedPromptRunsAfterAFailedTurn(t *testing.T) {
	b, fa := newTestBackend(t)
	ctx := context.Background()
	sess, _ := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
	_, _ = b.Subscribe(ctx)
	if err := b.Prompt(ctx, "/w", sess.ID, backend.Prompt{Text: "one"}); err != nil {
		t.Fatal(err)
	}
	first := <-fa.promptReqs
	if err := b.Prompt(ctx, "/w", sess.ID, backend.Prompt{Text: "two"}); err != nil {
		t.Fatal(err)
	}
	_ = fa.conn.respond(first.id, nil, &rpcError{Code: -32000, Message: "no"})
	select {
	case second := <-fa.promptReqs:
		fa.respond(second.id, map[string]any{"stopReason": "end_turn"})
	case <-time.After(5 * time.Second):
		t.Fatal("the queued prompt never ran")
	}
}

func TestOpenErrorsGetTheEnginesHint(t *testing.T) {
	hint := func(string) string { return "sign in first" }
	missing := func(method string) func(*fakeAgent) {
		return func(fa *fakeAgent) {
			fa.hook = func(fa *fakeAgent, id json.RawMessage, m string, _ map[string]any) bool {
				if m != method {
					return false
				}
				_ = fa.conn.respond(id, nil, &rpcError{Code: -32000, Message: "Missing API key for mistral provider."})
				return true
			}
		}
	}
	ctx := context.Background()
	b, _ := newTestBackendCfg(t, false, func(c *Config) { c.ErrorHint = hint }, missing("session/new"))
	if _, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{}); err == nil || err.Error() != "sign in first" {
		t.Errorf("session/new: %v", err)
	}
	for _, method := range []string{"session/load", "session/resume"} {
		b, _ := newTestBackendCfg(t, false, func(c *Config) { c.ErrorHint = hint }, missing(method))
		var err error
		if method == "session/load" {
			_, err = b.Transcript(ctx, "/w", "old")
		} else {
			st, _ := b.reg.getOrCreateListed("old", "/w")
			st.loaded = true // held already, so it is resumed rather than loaded
			err = b.Prompt(ctx, "/w", "old", backend.Prompt{Text: "x"})
		}
		if err == nil || err.Error() != "sign in first" {
			t.Errorf("%s: %v", method, err)
		}
	}
}
