package opencode

import (
	"fmt"
	"os"
	"strings"
)

// AgentShellEnv names the variable that points at the shell opencode starts the agent's commands
// with. The hosted image (cloud environments) sets it to a wrapper that runs each command in its own
// user, process and mount namespace, so a command cannot read galopin's or opencode's
// credentials (/proc/<pid>/environ, galopin's state directory). Unset everywhere else: opencode
// then picks its shell as usual.
const AgentShellEnv = "GALOPIN_AGENT_SHELL"

// withAgentShell sets SHELL, for the supervised opencode only, to the agent shell when one is
// configured. A configured shell that is missing or not executable is an error: the commands must
// never fall back to running unwrapped without anyone noticing.
func withAgentShell(env []string) ([]string, error) {
	path := ""
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, AgentShellEnv+"="); ok {
			path = v
		}
	}
	if path == "" {
		return env, nil
	}
	fi, err := os.Stat(path)
	if err != nil || fi.IsDir() || fi.Mode()&0o111 == 0 {
		return nil, fmt.Errorf("%s names %q, which is not an executable file: the agent's commands are not started without it", AgentShellEnv, path)
	}
	kept := make([]string, 0, len(env)+1)
	for _, kv := range env {
		if !strings.HasPrefix(kv, "SHELL=") {
			kept = append(kept, kv)
		}
	}
	return append(kept, "SHELL="+path), nil
}
