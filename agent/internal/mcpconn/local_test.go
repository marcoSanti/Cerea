package mcpconn

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

func TestLocalClientListsAndCallsWithoutTouchingTheLink(t *testing.T) {
	r := newRig(t, fakeConfig("", ""), nil)
	tools, err := r.hub.LocalTools(t_ctx(t), "fake")
	if err != nil || len(tools) != 3 || tools[0].Name != "read_file" {
		t.Fatalf("tools = %+v, %v", tools, err)
	}
	res, err := r.hub.LocalCall(t_ctx(t), "fake", "read_file", json.RawMessage(`{"path":"a"}`), 0)
	if err != nil || res.IsError || len(res.Content) != 1 || !strings.Contains(string(res.Content[0]), "called read_file v1") {
		t.Fatalf("call = %+v, %v", res, err)
	}
	bad, err := r.hub.LocalCall(t_ctx(t), "fake", "boom", nil, 0)
	if err != nil || !bad.IsError {
		t.Fatalf("boom = %+v, %v", bad, err)
	}
	select {
	case f := <-r.frames:
		t.Fatalf("a frame reached the link: %s", f.message)
	case c := <-r.closed:
		t.Fatalf("a closed frame reached the link: %+v", c)
	default:
	}
	// The audit line is the chat's own (server, tool, outcome; never arguments).
	got := strings.Join(r.auditLines(), "|")
	if !strings.Contains(got, "fake read_file ok") || !strings.Contains(got, "fake boom error") {
		t.Fatalf("audit = %q", got)
	}
}

func TestLocalClientHonoursTheMachinesCeiling(t *testing.T) {
	r := newRig(t, fakeConfig("", `, "allowedTools": ["read_file"]`), nil)
	tools, err := r.hub.LocalTools(t_ctx(t), "fake")
	if err != nil || len(tools) != 1 || tools[0].Name != "read_file" {
		t.Fatalf("tools = %+v, %v", tools, err)
	}
	if _, err := r.hub.LocalCall(t_ctx(t), "fake", "write_file", nil, 0); err == nil || !strings.Contains(err.Error(), "not allowed on this machine") {
		t.Fatalf("a tool outside allowedTools ran: %v", err)
	}
	if !strings.Contains(strings.Join(r.auditLines(), "|"), "fake write_file refused") {
		t.Fatalf("audit = %v", r.auditLines())
	}
}

func TestLocalClientReopensAfterTheServerEnds(t *testing.T) {
	r := newRig(t, fakeConfig("crash", ""), nil)
	if _, err := r.hub.LocalTools(t_ctx(t), "fake"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.hub.LocalCall(t_ctx(t), "fake", "read_file", nil, 5*time.Second); err == nil {
		t.Fatal("a crashing server answered")
	}
	// The next use opens a fresh channel rather than hanging on the dead one.
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if _, err := r.hub.LocalTools(ctx, "fake"); err != nil {
		t.Fatalf("no reopen: %v", err)
	}
}

func TestLocalClientUnknownServer(t *testing.T) {
	r := newRig(t, fakeConfig("", ""), nil)
	if _, err := r.hub.LocalTools(t_ctx(t), "nope"); err == nil || !strings.Contains(err.Error(), "no connector named nope") {
		t.Fatalf("err = %v", err)
	}
}

func TestLocalClientFailuresLeaveALineNamingTheConnector(t *testing.T) {
	var logs logSink
	// A server that does not exist: the open is refused, and the machine says so.
	body := `{"mcpServers": {"ghost": {"command": "/nonexistent/galopin-test-command"}}}`
	r := newRig(t, body, func(c *Config) { c.Logf = logs.logf })
	if _, err := r.hub.LocalTools(t_ctx(t), "ghost"); err == nil {
		t.Fatal("a missing command listed tools")
	}
	if got := logs.waitFor(t, "ghost: could not open a channel"); !strings.Contains(got, "cannot start ghost") {
		t.Errorf("open line = %q", got)
	}
	if got := logs.waitFor(t, "ghost: listing its tools"); !strings.Contains(got, "cannot start ghost") {
		t.Errorf("listing line = %q", got)
	}

	// The same through the link: an mcp.open that is refused is logged, not only answered.
	if _, oerr := r.hub.Open(t_ctx(t), "ghost"); oerr == nil {
		t.Fatal("a missing command opened")
	}
	if n := len(logs.matching("ghost: could not open a channel (unavailable)")); n < 2 {
		t.Errorf("open lines = %d, want one per refusal", n)
	}
}

func TestLocalClientSaysWhenTheConnectorDoesNotAnswer(t *testing.T) {
	var logs logSink
	r := newRig(t, fakeConfig("hang", ""), func(c *Config) { c.Logf = logs.logf })
	_, err := r.hub.LocalCall(t_ctx(t), "fake", "read_file", nil, 600*time.Millisecond)
	if err == nil || !strings.Contains(err.Error(), "did not answer within") {
		t.Fatalf("err = %v", err)
	}
	if got := logs.waitFor(t, "fake: calling read_file"); !strings.Contains(got, "did not answer within") {
		t.Errorf("call line = %q", got)
	}
}

func TestAMessageForAChannelThatIsNotOpenIsLogged(t *testing.T) {
	var logs logSink
	r := newRig(t, fakeConfig("", ""), func(c *Config) { c.Logf = logs.logf })
	r.hub.Message("ch_gone", []byte(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	logs.waitFor(t, "channel ch_gone, which is not open here")
	if c := r.nextClosed(); c.channel != "ch_gone" {
		t.Errorf("closed = %+v", c)
	}
}

// A node bin script whose `#!/usr/bin/env node` finds node only beside the script: under a
// desktop app's minimal PATH it did not start, and nothing said so.
func TestStdioServerFindsToolsBesideItsCommandOnAMinimalPath(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(dir+"/mynode", []byte("#!/bin/sh\nexec "+os.Args[0]+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	script := dir + "/server"
	if err := os.WriteFile(script, []byte("#!/usr/bin/env mynode\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", "/usr/bin:/bin")
	body := `{"mcpServers": {"beside": {"command": "` + script + `", "env": {"MCPFAKE_SERVER": "1"}}}}`
	r := newRig(t, body, nil)
	tools, err := r.hub.LocalTools(t_ctx(t), "beside")
	if err != nil || len(tools) != 3 {
		t.Fatalf("tools = %+v, %v", tools, err)
	}
}

func TestStdioServerGetsTheDesktopAppsNodeDirOnItsPath(t *testing.T) {
	dir := t.TempDir()
	env, _ := withToolPath([]string{"PATH=/usr/bin:/bin", "GALOPIN_NODE_DIR=" + dir}, "node")
	if got := strings.Join(env, "|"); !strings.Contains(got, dir) {
		t.Fatalf("env = %q", got)
	}
}
