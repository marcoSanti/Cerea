package main

import (
	"context"
	"encoding/json"
	"testing"

	"galopin/internal/permrules"
)

// A map sent with onlyIfAuto never puts a session back on Auto.
func TestOnlyIfAutoLeavesAnotherWordAlone(t *testing.T) {
	ctx := context.Background()
	mc, rb, _ := classMachine(t, nil)
	send := func() {
		t.Helper()
		args := `{"sessionId":"s1","mode":"ask","autoClasses":{"command":"run"},"onlyIfAuto":true}`
		if _, operr := mc.opSessionSetPermissionMode(ctx, json.RawMessage(args)); operr != nil {
			t.Fatal(operr)
		}
	}
	for _, mode := range []permrules.Action{permrules.Deny, permrules.Ask, permrules.Allow} {
		if err := rb.SetPermissionMode(ctx, "/x", "s1", mode); err != nil {
			t.Fatal(err)
		}
		send()
		if _, auto := rb.AutoClasses("s1"); auto || rb.PermissionMode("s1") != mode {
			t.Errorf("%s: the session changed to %s, auto %v", mode, rb.PermissionMode("s1"), auto)
		}
	}
	if err := rb.SetAuto(ctx, "/x", "s1", map[string]string{"command": "ask"}); err != nil {
		t.Fatal(err)
	}
	send()
	if got, _ := rb.AutoClasses("s1"); got["command"] != "run" {
		t.Errorf("an Auto session kept %v", got)
	}
}
