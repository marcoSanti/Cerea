package main

import (
	"context"
	"testing"

	"galopin/internal/backend"
	"galopin/internal/permrules"
	"galopin/internal/policy"
)

func askRelayed(mc *machine, id string, metadata map[string]any) {
	mc.mat.ApplyBackendEvent(context.Background(), backend.BackendEvent{
		WorkspaceDir: "/x", SessionID: "s1",
		Event: backend.Event{Kind: backend.EventPermissionAsked, Request: &backend.PermissionRequest{ID: id, SessionID: "s1", Tool: "session_send", Metadata: metadata}},
	})
}

// Cerea's rule answers the card of a relayed call only when this computer's own
// state says the calling session runs it (ADR 0121).
func TestRuleReplyToARelayedCallFollowsThisComputersState(t *testing.T) {
	relayed := map[string]any{"relay": true}
	for _, tc := range []struct {
		name     string
		mode     permrules.Action
		auto     map[string]string
		metadata map[string]any
		mutate   func(*policy.Policy)
		want     bool
	}{
		{name: "Allow", mode: permrules.Allow, metadata: relayed, want: true},
		{name: "Ask", mode: permrules.Ask, metadata: relayed},
		{name: "Plan", mode: permrules.Deny, metadata: relayed},
		{name: "Auto, agents run", auto: map[string]string{"agents": "run"}, metadata: relayed, want: true},
		{name: "Auto, agents ask", auto: map[string]string{"agents": "ask"}, metadata: relayed},
		{name: "Allow, not a relayed call", mode: permrules.Allow, metadata: map[string]any{}},
		{name: "Allow, relayed coordination off here", mode: permrules.Allow, metadata: relayed,
			mutate: func(p *policy.Policy) { p.RelayedCoordination = policy.TerminalDenied }},
		{name: "Allow, agents denied here", mode: permrules.Allow, metadata: relayed,
			mutate: func(p *policy.Policy) { p.Permission.Deny = []string{"agents"} }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mc, rb, _ := classMachine(t, tc.mutate)
			ctx := context.Background()
			if tc.auto != nil {
				if err := rb.SetAuto(ctx, "/x", "s1", tc.auto); err != nil {
					t.Fatal(err)
				}
			} else if err := rb.SetPermissionMode(ctx, "/x", "s1", tc.mode); err != nil {
				t.Fatal(err)
			}
			askRelayed(mc, "gp_1", tc.metadata)
			_, operr := mc.opPermissionReply(ctx, replyArgs(t, "gp_1", "once", map[string]any{"kind": "rule"}))
			if got := operr == nil; got != tc.want {
				t.Fatalf("accepted = %v (%v), want %v", got, operr, tc.want)
			}
			if operr != nil && operr.Code != "invalid" {
				t.Errorf("code = %q", operr.Code)
			}
		})
	}
}
