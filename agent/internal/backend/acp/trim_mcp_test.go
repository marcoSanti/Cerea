package acp

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
)

// A replayed session galopin drops from memory is still held by the agent, which may
// ignore the servers of a reload: the reload offers the endpoint it already has.
func TestReloadingATrimmedSessionKeepsItsMCPEndpoint(t *testing.T) {
	var fail, loads = false, map[string][]any{}
	b, fa := newTestBackendWith(t, true, true)
	fa.hook = func(fa *fakeAgent, id json.RawMessage, m string, p map[string]any) bool {
		if m != "session/load" {
			return false
		}
		sid := getStr(p, "sessionId")
		loads[sid], _ = p["mcpServers"].([]any)
		if fail {
			_ = fa.conn.respond(id, nil, &rpcError{Code: -32603, Message: "no"})
		} else {
			fa.respond(id, map[string]any{})
		}
		return true
	}
	iss := &fakeIssuer{}
	b.SetMCPIssuer(iss)
	ctx := context.Background()
	read := func(sid string) error { _, err := b.Transcript(ctx, "/w", sid); return err }
	if err := read("old"); err != nil {
		t.Fatal(err)
	}
	others := func() {
		for i := range maxReplayedSessions {
			if err := read(fmt.Sprintf("other-%d", i)); err != nil {
				t.Fatal(err)
			}
		}
	}
	others()
	first := iss.minted[0]
	minted := len(iss.minted)
	fail = true
	if err := read("old"); err == nil {
		t.Fatal("the failed load was not reported")
	}
	fail = false
	if err := read("old"); err != nil {
		t.Fatal(err)
	}
	if len(iss.minted) != minted || first.revoked || first.session != "old" {
		t.Fatalf("minted %d then %d, first endpoint %+v", minted, len(iss.minted), first)
	}
	if fmt.Sprint(loads["old"]) != fmt.Sprint(mcpEntry(first)) {
		t.Fatalf("offered %v", loads["old"])
	}

	// after a restart of the agent nothing holds it: a new endpoint, the old one revoked
	others()
	b.reg.deactivateAll()
	minted = len(iss.minted)
	if err := b.openSession(ctx, "/w", b.reg.getOrCreate("old", "/w"), true); err != nil {
		t.Fatal(err)
	}
	if len(iss.minted) != minted+1 || !first.revoked {
		t.Fatalf("minted %d then %d, revoked %v", minted, len(iss.minted), first.revoked)
	}
}
