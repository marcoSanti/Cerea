package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"galopin/internal/backend"
	"galopin/internal/mcpserve"
	"galopin/internal/mockllm"
)

// askRound runs one turn in which the model calls galopin's ask_user, and fails unless
// the card comes and the answer reaches the model.
func (r *vibeRig) askRound(sessionID, round string) {
	r.t.Helper()
	r.scenario(mockllm.Scenario{
		ToolCalls:    []mockllm.ToolCall{{ID: "call_" + round, Name: "run_typescript", Arguments: askUserProgram}},
		FinishReason: "tool_calls",
		Routes:       []mockllm.Route{{Contains: "answered " + round, Scenario: mockllm.Scenario{Content: []string{"done"}, FinishReason: "stop"}}},
	})
	ctx := context.Background()
	if err := r.b.Prompt(ctx, r.work, sessionID, backend.Prompt{Text: "set it up " + round}); err != nil {
		r.t.Fatal(err)
	}
	asked := false
	deadline := time.After(time.Minute)
	for {
		select {
		case ev := <-r.events:
			if ev.SessionID != sessionID {
				continue
			}
			switch e := ev.Event; e.Kind {
			case backend.EventQuestionAsked:
				asked = true
				if err := r.b.(backend.Asker).ReplyQuestion(ctx, r.work, sessionID, e.QuestionRequestID, [][]string{{round}}); err != nil {
					r.t.Fatal(err)
				}
			case backend.EventStatus:
				if e.Status == backend.StatusIdle {
					if !asked {
						r.t.Fatalf("%s: the turn ended with no question card: ask_user is not reachable", round)
					}
					return
				}
			}
		case <-deadline:
			r.t.Fatalf("%s: the turn did not end", round)
		}
	}
}

// offerAskUser gives the current backend galopin's MCP server with ask_user.
func (r *vibeRig) offerAskUser() {
	r.t.Helper()
	b := r.b
	srv := mcpserve.New(mcpTools, func(ctx context.Context, session, tool string, args json.RawMessage) (string, error) {
		qs, err := parseAskUser(args)
		if err != nil {
			return "", err
		}
		answered, err := b.(backend.QuestionHost).AskQuestions(ctx, r.work, session, qs)
		if err != nil {
			return "", err
		}
		return "The person answered " + strings.Join(answered[0], ","), nil
	}, "test")
	ts := httptest.NewServer(srv.Handler())
	r.t.Cleanup(func() { _ = b.Stop(); ts.Close() })
	b.(backend.MCPHost).SetMCPIssuer(&mcpGate{srv: srv, base: ts.URL})
}

// Vibe ignores the MCP servers of a session it already holds: one galopin dropped from
// memory and reloads keeps ask_user.
func TestVibeEngineTrimmedSessionKeepsAskUser(t *testing.T) {
	r := newVibeRig(t)
	ctx := context.Background()
	r.offerAskUser()
	// more sessions than galopin keeps replays of (acp maxReplayedSessions, 8)
	var ids []string
	for i := range 10 {
		s, err := r.b.CreateSession(ctx, r.work, backend.CreateSessionOptions{})
		if err != nil {
			t.Fatal(err)
		}
		r.scenario(mockllm.Scenario{Content: []string{"ok"}, FinishReason: "stop"})
		r.turn(s.ID, fmt.Sprintf("hello %d", i), backend.DecisionOnce)
		ids = append(ids, s.ID)
	}
	// only a session loaded from Vibe's history is trimmed
	_ = r.b.Stop()
	r.start()
	r.offerAskUser()
	read := func(id string) {
		t.Helper()
		if _, err := r.b.Transcript(ctx, r.work, id); err != nil {
			t.Fatal(err)
		}
	}
	read(ids[0])
	r.askRound(ids[0], "before")
	for _, id := range ids[1:] {
		read(id)
	}
	read(ids[0])
	r.askRound(ids[0], "after")
}

// The chosen effort survives a restart of galopin, Default clears it for good.
func TestVibeEngineEffortSurvivesARestart(t *testing.T) {
	r := newVibeRig(t)
	ctx := context.Background()
	effortOf := func(probe string) string {
		log := r.requestLog()
		for i := len(log) - 1; i >= 0; i-- {
			if slices.Contains(log[i].Prompts, probe) {
				return log[i].Headers["x-body-reasoning-effort"]
			}
		}
		t.Fatal("no request of the probe turn")
		return ""
	}
	listed := func(id string) string {
		t.Helper()
		l, err := r.b.ListSessions(ctx, r.work)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range l {
			if s.ID == id {
				return s.Effort
			}
		}
		t.Fatalf("%s is not listed", id)
		return ""
	}
	restart := func() {
		_ = r.b.Stop()
		r.start()
	}
	r.scenario(mockllm.Scenario{Content: []string{"ok"}, FinishReason: "stop"})
	sess, err := r.b.CreateSession(ctx, r.work, backend.CreateSessionOptions{Title: "keep"})
	if err != nil {
		t.Fatal(err)
	}
	r.turn(sess.ID, "effort-probe first", backend.DecisionOnce)
	if _, err := r.b.(backend.EffortSetter).SetEffort(ctx, r.work, sess.ID, "high"); err != nil {
		t.Fatal(err)
	}
	restart()
	if got := listed(sess.ID); got != "high" {
		t.Fatalf("listed effort after a restart = %q, want high", got)
	}
	r.turn(sess.ID, "effort-probe restarted", backend.DecisionOnce)
	if got := effortOf("effort-probe restarted"); got != "high" {
		t.Fatalf("reasoning_effort after a restart = %q, want high", got)
	}
	if _, err := r.b.(backend.EffortSetter).SetEffort(ctx, r.work, sess.ID, ""); err != nil {
		t.Fatal(err)
	}
	restart()
	if got := listed(sess.ID); got != "" {
		t.Fatalf("Default was not kept: %q", got)
	}
	r.turn(sess.ID, "effort-probe default", backend.DecisionOnce)
	if got := effortOf("effort-probe default"); got != "" {
		t.Fatalf("Default sent reasoning_effort %q", got)
	}
}
