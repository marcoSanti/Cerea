package main

import (
	"context"
	"encoding/json"
	"testing"

	"galopin/internal/backend"
	backendacp "galopin/internal/backend/acp"
	"galopin/internal/decide"
	"galopin/internal/policy"
)

// acpRules is the rule backend with the ACP adapter's reading of an ask.
type acpRules struct{ *ruleBackend }

func (acpRules) NormalizeAsk(req backend.PermissionRequest) (string, []string) {
	return (&backendacp.Backend{}).NormalizeAsk(req)
}

// An ACP ask is named by the engine's word for the call (fetch, execute) and decided on
// galopin's key (webfetch, bash): "always" is stored under the key, so it is not asked again.
func TestAlwaysOnAnACPAskIsNotAskedAgain(t *testing.T) {
	const dir = "/x"
	ask := func(id, tool, kind, command string, paths ...string) backend.PermissionRequest {
		m := map[string]any{"kind": kind}
		if command != "" {
			m["command"] = command
		}
		if len(paths) > 0 {
			m["paths"] = paths
		}
		return backend.PermissionRequest{ID: id, SessionID: "s1", Tool: tool, Metadata: map[string]any{"acp": m}}
	}
	for _, c := range []struct {
		name  string
		first backend.PermissionRequest
		again backend.PermissionRequest
		want  decide.Verdict
	}{
		{"fetch", ask("1", "fetch", "fetch", "", "https://a.test/x"), ask("2", "fetch", "fetch", "", "https://a.test/x"), decide.Once},
		{"another url", ask("1", "fetch", "fetch", "", "https://a.test/x"), ask("2", "fetch", "fetch", "", "https://a.test/y"), decide.Card},
		{"command", ask("1", "execute", "execute", "go test ./..."), ask("2", "execute", "execute", "go test ./..."), decide.Once},
		{"another command", ask("1", "execute", "execute", "go test ./..."), ask("2", "execute", "execute", "go vet ./..."), decide.Card},
		{"edit", ask("1", "edit", "edit", "", "/x/a.go"), ask("2", "edit", "edit", "", "/x/a.go"), decide.Once},
		{"delete", ask("1", "delete", "delete", "", "/x/a.go"), ask("2", "delete", "delete", "", "/x/a.go"), decide.Once},
		{"another file", ask("1", "edit", "edit", "", "/x/a.go"), ask("2", "edit", "edit", "", "/x/b.go"), decide.Card},
		// one key stands for every tool of an unknown kind: nothing is stored
		{"unknown tool", ask("1", "srv__one", "other", ""), ask("2", "srv__two", "other", ""), decide.Card},
		// a path beside a command is not an approval to run it
		{"command with a path", ask("1", "execute", "execute", "cat s.sh", "/x/s.sh"), ask("2", "execute", "execute", "/x/s.sh"), decide.Card},
	} {
		t.Run(c.name, func(t *testing.T) {
			mc, rb, _ := newRuleMachine(t, policy.Default())
			b := acpRules{rb}
			mc.back = b
			first := c.first
			mc.mat.ApplyBackendEvent(context.Background(), backend.BackendEvent{WorkspaceDir: dir, SessionID: "s1",
				Event: backend.Event{Kind: backend.EventPermissionAsked, Request: &first}})
			args, _ := json.Marshal(map[string]any{"sessionId": "s1", "requestId": "1", "decision": "always"})
			if _, operr := mc.opPermissionReply(context.Background(), args); operr != nil {
				t.Fatal(operr)
			}
			if got := mc.decideAsk(b, dir, c.again); got.Verdict != c.want {
				t.Errorf("verdict %v (%s), want %v; stored %+v", got.Verdict, got.Step, c.want, rb.Exceptions("s1"))
			}
		})
	}
}
