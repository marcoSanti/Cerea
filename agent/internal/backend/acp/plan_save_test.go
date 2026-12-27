package acp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"galopin/internal/backend"
	"galopin/internal/permrules"
)

// A failed write of the Plan list is written again, by the next Deny or any other change.
func TestAFailedPlanSaveIsTriedAgain(t *testing.T) {
	for name, next := range map[string]func(*Backend) error{
		"deny again": func(b *Backend) error {
			return b.SetPermissionMode(context.Background(), "/w", "s", permrules.Deny)
		},
		"another session": func(b *Backend) error {
			return b.SetPermissionMode(context.Background(), "/w", "other", permrules.Allow)
		},
		"a deleted session": func(b *Backend) error { b.sels.forget("gone"); return nil },
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "plan.json")
			if err := os.Mkdir(path, 0o700); err != nil {
				t.Fatal(err)
			}
			cfg := func(c *Config) { c.PlanPath = path }
			b, _ := newTestBackendCfg(t, false, cfg)
			if err := b.SetPermissionMode(context.Background(), "/w", "s", permrules.Deny); err == nil {
				t.Fatal("the write did not fail")
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if err := next(b); err != nil {
				t.Fatal(err)
			}
			after, _ := newTestBackendCfg(t, false, cfg)
			if got := after.PermissionMode("s"); got != permrules.Deny {
				t.Errorf("after a restart: %s", got)
			}
		})
	}
}

func TestAStillFailingPlanSaveFailsNoOtherChange(t *testing.T) {
	b, _ := newTestBackendCfg(t, false, func(c *Config) { c.PlanPath = t.TempDir() })
	ctx := context.Background()
	_ = b.SetPermissionMode(ctx, "/w", "s", permrules.Deny)
	if err := b.SetPermissionMode(ctx, "/w", "s", permrules.Deny); err == nil {
		t.Error("Deny again was reported kept")
	}
	if err := b.SetPermissionMode(ctx, "/w", "other", permrules.Allow); err != nil || b.PermissionMode("other") != permrules.Allow {
		t.Errorf("another session: %v, %s", err, b.PermissionMode("other"))
	}
}

func TestAForkThatCannotBeKeptOnPlanIsDeleted(t *testing.T) {
	b, fa := newTestBackendCfg(t, false, func(c *Config) {
		c.Fork, c.DeleteExtension, c.PlanPath = true, true, t.TempDir()
	})
	fa.hook = func(fa *fakeAgent, id json.RawMessage, method string, _ map[string]any) bool {
		switch method {
		case "session/fork":
			fa.respond(id, map[string]any{"sessionId": "forked-1", "configOptions": []any{}})
		case "_session/delete":
			fa.respond(id, map[string]any{})
		default:
			return false
		}
		return true
	}
	ctx := context.Background()
	sess, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
	if err != nil {
		t.Fatal(err)
	}
	_ = b.SetPermissionMode(ctx, "/w", sess.ID, permrules.Deny)
	if _, err := b.Fork(ctx, "/w", sess.ID, "", "Fork"); err == nil {
		t.Fatal("a fork that is not kept on Plan was returned")
	}
	if len(fa.called("_session/delete")) != 1 {
		t.Error("the copy was not deleted")
	}
	if _, ok := b.reg.get("forked-1"); ok {
		t.Error("the copy is still held")
	}
}

// An ACP failure carries no HTTP status: the message says it is not a provider refusal.
func TestAFailedTurnsErrorIsMarkedAsItsOwnWords(t *testing.T) {
	b, fa := newTestBackend(t)
	ctx := context.Background()
	sess, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
	if err != nil {
		t.Fatal(err)
	}
	events, _ := b.Subscribe(ctx)
	for name, answer := range map[string]func(fakePromptReq){
		"stop reason": func(pr fakePromptReq) { fa.respond(pr.id, map[string]any{"stopReason": "max_tokens"}) },
		"rpc error": func(pr fakePromptReq) {
			_ = fa.conn.respond(pr.id, nil, &rpcError{Code: -32000, Message: "sign in"})
		},
	} {
		failedTurn(t, b, fa, events, sess.ID, answer)
		tr, _ := b.Transcript(ctx, "/w", sess.ID)
		if last := tr.Messages[len(tr.Messages)-1].Message; last.Error == "" || !last.ErrorVerbatim {
			t.Errorf("%s: %+v", name, last)
		}
	}
}

// Vibe words its provider's HTTP refusal in the message: that one is framed, live and stored.
func TestAProvidersHTTPRefusalIsNotMarkedAsOwnWords(t *testing.T) {
	b, fa := newTestBackend(t)
	ctx := context.Background()
	sess, err := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
	if err != nil {
		t.Fatal(err)
	}
	events, _ := b.Subscribe(ctx)
	evs := failedTurn(t, b, fa, events, sess.ID, func(pr fakePromptReq) {
		_ = fa.conn.respond(pr.id, nil, &rpcError{Code: -32603, Message: "Client error '422 Unprocessable Entity' for url 'x'"})
	})
	code := ""
	for _, e := range evs {
		if e.Kind == backend.EventError {
			code = e.ErrorCode
		}
	}
	tr, _ := b.Transcript(ctx, "/w", sess.ID)
	if last := tr.Messages[len(tr.Messages)-1].Message; code != "422" || last.ErrorVerbatim || last.Error == "" {
		t.Errorf("code %q, message %+v", code, last)
	}
}
