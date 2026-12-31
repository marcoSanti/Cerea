package main

import (
	"context"
	"testing"

	"galopin/internal/backend"
	"galopin/internal/permrules"
)

// Cerea's rule answers an outside-access card only when this computer would
// have run the same ask with its session on Secret rules.
func TestRuleReplyToOutsideAccessFollowsSecretRules(t *testing.T) {
	auto := map[string]string{"edit": "run", "outside": "ask"}
	for _, tc := range []struct {
		name    string
		auto    map[string]string
		mode    permrules.Action
		tool    string
		pattern string
		want    bool
	}{
		{name: "a read outside", auto: auto, tool: "read", pattern: "/srv/data/report.csv", want: true},
		{name: "an edit outside", auto: auto, tool: "edit", pattern: "/srv/data/report.csv", want: true},
		{name: "a folder outside", auto: auto, tool: "external_directory", pattern: "/srv/data/*", want: true},
		{name: "a session on Ask", mode: permrules.Ask, tool: "read", pattern: "/srv/data/report.csv"},
		{name: "a session on Plan", mode: permrules.Deny, tool: "read", pattern: "/srv/data/report.csv"},
		{name: "a credential store", auto: auto, tool: "read", pattern: "~/.ssh/id_ed25519"},
		{name: "a .env file", auto: auto, tool: "read", pattern: "/srv/data/.env"},
		{name: "a command", auto: auto, tool: "bash", pattern: "cat /srv/data/report.csv"},
		{name: "a write into .git", auto: auto, tool: "edit", pattern: "/x/.git/config"},
		{name: "a write into another repository's .git", auto: auto, tool: "edit", pattern: "/srv/data/.git/config"},
		{name: "a file inside the project", auto: auto, tool: "read", pattern: "a.go"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mc, rb, _ := classMachine(t, nil)
			ctx := context.Background()
			if tc.auto != nil {
				if err := rb.SetAuto(ctx, "/x", "s1", tc.auto); err != nil {
					t.Fatal(err)
				}
			} else if err := rb.SetPermissionMode(ctx, "/x", "s1", tc.mode); err != nil {
				t.Fatal(err)
			}
			mc.mat.ApplyBackendEvent(ctx, backend.BackendEvent{WorkspaceDir: "/x", SessionID: "s1", Event: backend.Event{
				Kind: backend.EventPermissionAsked, Request: &backend.PermissionRequest{
					ID: "per_1", SessionID: "s1", Tool: tc.tool, Patterns: []string{tc.pattern},
				},
			}})
			// An ask this computer settled itself leaves nothing to reply to.
			if _, held := pendingClass(mc, "per_1"); !held {
				if tc.want {
					t.Fatal("no card was left to answer")
				}
				return
			}
			_, operr := mc.opPermissionReply(ctx, replyArgs(t, "per_1", "once", map[string]any{"kind": "rule"}))
			if got := operr == nil; got != tc.want {
				t.Fatalf("accepted = %v (%v), want %v", got, operr, tc.want)
			}
		})
	}
}
