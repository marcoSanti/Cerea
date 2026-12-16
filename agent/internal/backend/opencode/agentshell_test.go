package opencode

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWithAgentShell(t *testing.T) {
	dir := t.TempDir()
	sh := filepath.Join(dir, "agent-shell")
	if err := os.WriteFile(sh, []byte("#!/bin/sh\nexec sh \"$@\"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	// not configured: nothing changes (the user's SHELL stays)
	in := []string{"A=1", "SHELL=/bin/zsh"}
	out, err := withAgentShell(in)
	if err != nil || strings.Join(out, ",") != "A=1,SHELL=/bin/zsh" {
		t.Fatalf("unconfigured: %v %v", out, err)
	}
	// configured: SHELL is the wrapper, once
	out, err = withAgentShell([]string{"A=1", "SHELL=/bin/bash", AgentShellEnv + "=" + sh})
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for _, kv := range out {
		if strings.HasPrefix(kv, "SHELL=") {
			n++
			if kv != "SHELL="+sh {
				t.Errorf("SHELL = %q, want the wrapper", kv)
			}
		}
	}
	if n != 1 {
		t.Errorf("SHELL appears %d times, want once", n)
	}
	// configured but missing, a directory, or not executable: refuses
	plain := filepath.Join(dir, "plain")
	_ = os.WriteFile(plain, []byte("x"), 0o644)
	for _, bad := range []string{filepath.Join(dir, "none"), dir, plain} {
		if _, err := withAgentShell([]string{AgentShellEnv + "=" + bad}); err == nil {
			t.Errorf("%s: want an error", bad)
		}
	}
}
