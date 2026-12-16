package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"galopin/internal/backend"
)

// The agent's commands go through GALOPIN_AGENT_SHELL (the hosted image's namespace wrapper), with
// the real opencode: its bash tool starts the shell named by SHELL with `-c <command>`, and the
// output comes back as usual. Gated by GALOPIN_OPENCODE_IT=1. What the wrapper itself keeps out of
// reach is proved in the sandbox integration test (sandbox/test/agentshell.integration.test.ts).
func TestAgentShellRunsTheBashTool(t *testing.T) {
	root := t.TempDir()
	log := filepath.Join(root, "invoked")
	shell := filepath.Join(root, "agent-shell")
	script := "#!/bin/bash\nprintf '%s\\n' \"$*\" >> " + log + "\nexec /bin/bash \"$@\"\n"
	if err := os.WriteFile(shell, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	r := newPermRig(t, permRigOpts{env: []string{"GALOPIN_AGENT_SHELL=" + shell}})
	s := r.session("agent-shell", "")
	r.setMode(s, "allow")
	ask, part, mark := r.tryCall(s, "bash", bashArgs("echo from-the-agent-shell"))
	if ask != nil || part.ToolStatus != backend.ToolCompleted {
		t.Fatalf("bash: ask=%v part=%+v, want it to run", ask, part)
	}
	r.idle(s, mark)
	if !strings.Contains(part.Output, "from-the-agent-shell") {
		t.Errorf("the output is %q, want the command's output", part.Output)
	}
	got, _ := os.ReadFile(log)
	if !strings.Contains(string(got), "echo from-the-agent-shell") {
		t.Errorf("the agent shell was not used for the command (its log: %q)", got)
	}
}
