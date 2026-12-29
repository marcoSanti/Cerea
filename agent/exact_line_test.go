package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"galopin/internal/backend"
	"galopin/internal/decide"
	"galopin/internal/policy"
)

// lineAsk is a bash ask as opencode raises it: the patterns are parts of the line.
func lineAsk(line, workdir string, patterns ...string) backend.PermissionRequest {
	md := map[string]any{}
	if line != "" {
		md["command"] = line
	}
	if workdir != "" {
		md["workdir"] = workdir
	}
	return backend.PermissionRequest{ID: "1", SessionID: "s1", Tool: "bash", Patterns: patterns, Metadata: md}
}

func alwaysOn(t *testing.T, req backend.PermissionRequest) (*machine, *ruleBackend, string) {
	t.Helper()
	mc, rb, _ := newRuleMachine(t, policy.Default())
	dir, _, operr := mc.resolveSession("s1")
	if operr != nil {
		t.Fatal(operr)
	}
	mc.mat.ApplyBackendEvent(context.Background(), backend.BackendEvent{WorkspaceDir: dir, SessionID: "s1",
		Event: backend.Event{Kind: backend.EventPermissionAsked, Request: &req}})
	args, _ := json.Marshal(map[string]any{"sessionId": "s1", "requestId": "1", "decision": "always"})
	if _, operr := mc.opPermissionReply(context.Background(), args); operr != nil {
		t.Fatal(operr)
	}
	return mc, rb, dir
}

// "Always" on a command is that full line: the same line is not asked again,
// a part of it or another line made of the same parts is.
func TestAlwaysOnBashIsTheExactLine(t *testing.T) {
	for _, c := range []struct {
		line     string
		patterns []string
		others   []backend.PermissionRequest
	}{
		{"cd sub && go test ./...", []string{"go test ./..."}, []backend.PermissionRequest{
			lineAsk("go test ./...", "", "go test ./..."),
			lineAsk("cd other && go test ./...", "", "go test ./..."),
		}},
		{"echo hi && rm x", []string{"echo hi", "rm x"}, []backend.PermissionRequest{
			lineAsk("rm x", "", "rm x"),
			lineAsk("rm x && echo hi", "", "rm x", "echo hi"),
			lineAsk("echo hi; rm x", "", "echo hi", "rm x"),
		}},
		{"  ls -la\n", []string{"ls -la"}, []backend.PermissionRequest{lineAsk("ls", "", "ls")}},
	} {
		mc, rb, dir := alwaysOn(t, lineAsk(c.line, "", c.patterns...))
		ex := rb.Exceptions("s1")
		if len(ex) != 1 || !reflect.DeepEqual(ex[0].Patterns, []string{strings.TrimSpace(c.line)}) {
			t.Fatalf("%q: stored %+v", c.line, ex)
		}
		if got := mc.decideAsk(rb, dir, lineAsk(c.line, "", c.patterns...)); got.Verdict != decide.Once {
			t.Errorf("%q again: %v (%s)", c.line, got.Verdict, got.Step)
		}
		for _, o := range c.others {
			if got := mc.decideAsk(rb, dir, o); got.Verdict != decide.Card {
				t.Errorf("%q then %q: %v (%s)", c.line, o.Metadata["command"], got.Verdict, got.Step)
			}
		}
	}
}

// What could not answer the same ask again is not stored: another folder, a line
// that is not plain.
func TestAlwaysOnOpencodeBashThatWouldDoNothingIsNotStored(t *testing.T) {
	for name, req := range map[string]backend.PermissionRequest{
		"another folder": lineAsk("go test", "/elsewhere", "go test"),
		"a redirect":     lineAsk("go test > log", "", "go test > log"),
		"a background":   lineAsk("go test &", "", "go test"),
		"a star":         lineAsk("cd s* && ls", "", "ls"),
	} {
		if _, rb, _ := alwaysOn(t, req); len(rb.Exceptions("s1")) != 0 {
			t.Errorf("%s: stored %+v", name, rb.Exceptions("s1"))
		}
	}
}

// A command asked to run in another folder is not stamped read-only, whichever
// shape the ask's metadata has.
func TestAskInAnotherFolderIsNotReadOnly(t *testing.T) {
	mc, _, _ := newRuleMachine(t, policy.Default())
	dir := t.TempDir()
	other := t.TempDir()
	for workdir, want := range map[string]bool{"": true, dir: true, other: false} {
		for name, req := range map[string]backend.PermissionRequest{
			"top": lineAsk("ls", workdir, "ls"),
			"acp": {SessionID: "s1", Tool: "bash", Patterns: []string{"ls"},
				Metadata: map[string]any{"acp": map[string]any{"command": "ls", "workdir": workdir}}},
		} {
			if _, ro, _ := mc.askClass(dir, req); ro != want {
				t.Errorf("%s workdir %q: read-only %v", name, workdir, ro)
			}
		}
	}
}

// A config.toml no refresh has rewritten still has the managed shell tools off.
func TestPinVibeShellTools(t *testing.T) {
	home := t.TempDir()
	if err := pinVibeShellTools(home); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(home, "config.toml")
	const rest = "# managed_shell_tools_enabled\n[tools.bash]\nmanaged_shell_tools_enabled = 1\n"
	for _, before := range []string{"", "managed_shell_tools_enabled = true\n", "managed_shell_tools_enabled = false\n"} {
		if err := os.WriteFile(path, []byte(before+rest), 0o600); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			if err := pinVibeShellTools(home); err != nil {
				t.Fatal(err)
			}
		}
		got, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if want := "managed_shell_tools_enabled = false\n" + rest; string(got) != want {
			t.Errorf("after %q: %q", before, got)
		}
	}
}

// A listing outside the workspace is marked as such, never read-only; the marks
// are the machine's own, and a rule may answer the marked ask only.
func TestOutsideListingIsMarkedAndARuleMayAnswerIt(t *testing.T) {
	mc, rb, _ := newRuleMachine(t, policy.Default())
	dir, _, operr := mc.resolveSession("s1")
	if operr != nil {
		t.Fatal(operr)
	}
	ls := "ls /nonexistent/AGENTS.md 2>/dev/null" // not under /tmp, a safe folder
	echo := `echo "exit: $?"`
	if _, ro, out := mc.askClass(dir, lineAsk(ls+"; "+echo, "", ls, echo)); ro || !out {
		t.Errorf("read-only %v, outside listing %v", ro, out)
	}
	for id, line := range map[string]string{"per_1": ls + "; " + echo, "per_2": "rm x"} {
		req := lineAsk(line, "", line)
		req.ID, req.ReadOnly, req.OutsideListing = id, false, true // the agent's claim
		mc.mat.ApplyBackendEvent(context.Background(), backend.BackendEvent{WorkspaceDir: dir, SessionID: "s1",
			Event: backend.Event{Kind: backend.EventPermissionAsked, Request: &req}})
	}
	if a := mc.askedRequest("s1", "per_1"); a == nil || a.ReadOnly || !a.OutsideListing {
		t.Fatalf("per_1: %+v", a)
	}
	if a := mc.askedRequest("s1", "per_2"); a == nil || a.ReadOnly || a.OutsideListing {
		t.Fatalf("per_2: %+v", a)
	}
	rule := map[string]any{"kind": "rule"}
	if _, operr := mc.opPermissionReply(context.Background(), replyArgs(t, "per_2", "once", rule)); operr == nil {
		t.Error("a rule answered an unmarked ask")
	}
	if _, operr := mc.opPermissionReply(context.Background(), replyArgs(t, "per_1", "once", rule)); operr != nil {
		t.Error(operr)
	}
	if len(rb.replies) != 1 || rb.replies[0] != backend.DecisionOnce {
		t.Errorf("replies = %v", rb.replies)
	}
}
