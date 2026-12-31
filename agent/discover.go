package main

// Finding the coding agents installed on this computer (ADR 0180). Looking is
// only LookPath and stat; asking a user's own install for its version is the one
// process, run when that agent is about to be started.

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"galopin/packaging"
)

// agentOrder is the order an agent is preferred in when nothing names a default.
var agentOrder = []string{engineOpencode, engineVibe, engineGoose}

// agentCommands is the program a user's own install of each agent puts on PATH.
var agentCommands = map[string]string{engineOpencode: "opencode", engineVibe: "vibe-acp", engineGoose: "goose"}

// agentName is how an agent is named to the user.
func agentName(engine string) string {
	if m := manifestEngine(engine); m != nil {
		return m.DisplayName
	}
	return engine
}

func testedVersion(engine string) string {
	if engine == engineOpencode {
		return packaging.OpencodeVersion()
	}
	return enginePins[manifestEngine(engine).Pin]()
}

// userBinDirs are the folders installers use that a service's PATH lacks.
var userBinDirs = func() []string {
	var dirs []string
	if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, ".local", "bin"), filepath.Join(home, ".opencode", "bin"))
	}
	return append(dirs, "/opt/homebrew/bin", "/usr/local/bin")
}

// userInstall is the program name on PATH, else in userBinDirs; "" when neither.
func userInstall(name string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	for _, d := range userBinDirs() {
		p := filepath.Join(d, name)
		if fi, err := os.Stat(p); err == nil && !fi.IsDir() && fi.Mode()&0o111 != 0 {
			return p
		}
	}
	return ""
}

// agentFound is an installed agent: what to run, and whether it is the user's own
// copy (never updated or written to, and held to the tested version).
type agentFound struct {
	engine string
	cmd    []string
	own    bool
}

// findAgent looks for an engine: its override variable, then galopin's pinned
// copy, then the user's own install. opencode has no override and no pinned
// folder: what the install line puts in ~/.opencode/bin is found as any other.
func findAgent(engine string) (agentFound, bool) {
	m := manifestEngine(engine)
	if m != nil {
		if cmd, err := m.command(); err == nil {
			return agentFound{engine: engine, cmd: cmd}, true
		}
		// An engine galopin refuses (a rejected manifest) is not looked for.
		if engineRefusal(engine) != nil {
			return agentFound{}, false
		}
	}
	p := userInstall(agentCommands[engine])
	if p == "" {
		return agentFound{}, false
	}
	cmd := []string{p}
	if m != nil {
		args := m.Binary.Args
		if m.Binary.OverrideArgs != nil {
			args = *m.Binary.OverrideArgs
		}
		cmd = append(cmd, args...)
	}
	return agentFound{engine: engine, cmd: cmd, own: true}, true
}

// engineAuto is `enroll --engine auto`: pair with what is installed.
const engineAuto = "auto"

// installedEngine is the first agent installed here, else opencode. In a
// container 'run' looks for nothing, so the user's own goose or Vibe would not
// be run there and does not count.
func installedEngine() string {
	for _, engine := range agentOrder {
		f, ok := findAgent(engine)
		if ok && !(f.own && engine != engineOpencode && inContainerForAgents()) {
			return engine
		}
	}
	return engineOpencode
}

// engineNote says which copy of the paired engine will run: the user's own
// install, or what galopin's installer put here.
func engineNote(engine, pinned string, installed func() string) string {
	if f, ok := findAgent(engine); ok && f.own {
		return fmt.Sprintf("engine: %s, your own install at %s (galopin never changes it; it is tested with %s).", agentName(engine), f.cmd[0], pinned)
	}
	return fmt.Sprintf("engine: %s %s. %s", agentName(engine), pinned, installed())
}

// vibeBin is the Vibe program this computer runs: galopin's own, else the user's.
func vibeBin() string {
	if cmd, err := vibeCommand(); err == nil {
		return cmd[0]
	}
	return userInstall(agentCommands[engineVibe])
}

func parseVersion(s string) (v [3]int, ok bool) {
	parts := strings.SplitN(strings.TrimPrefix(s, "v"), ".", 3)
	if len(parts) < 2 {
		return v, false
	}
	for i, p := range parts {
		p, _, _ = strings.Cut(p, "-")
		p, _, _ = strings.Cut(p, "+")
		n, err := strconv.Atoi(p)
		if err != nil {
			return v, false
		}
		v[i] = n
	}
	return v, true
}

// judgeVersion decides whether a user's own install may run beside the release
// galopin is tested with: not one older than its major.minor, or one that does
// not say which it is. detail is for the user, "" when there is nothing to say.
func judgeVersion(engine, have, tested string) (ok bool, detail string) {
	name := agentName(engine)
	t, _ := parseVersion(tested)
	needed := fmt.Sprintf("version %d.%d or later is needed", t[0], t[1])
	h, parsed := parseVersion(have)
	switch {
	case !parsed:
		return false, fmt.Sprintf("%s did not say which version it is, and %s.", name, needed)
	case h[0] < t[0] || h[0] == t[0] && h[1] < t[1]:
		return false, fmt.Sprintf("%s %s is installed, and %s.", name, strings.TrimPrefix(have, "v"), needed)
	case h[0] > t[0] || h[0] == t[0] && (h[1] > t[1] || h[2] > t[2]):
		return true, fmt.Sprintf("%s %s is newer than the version galopin is tested with (%s).", name, strings.TrimPrefix(have, "v"), tested)
	}
	return true, ""
}

// ownVersion asks a user's own install for its version, in the environment
// galopin runs that agent in, so it reads galopin's home and not the user's.
func ownVersion(ctx context.Context, f agentFound, credsPath string) string {
	// generous: a first run of a new binary is scanned by macOS
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, f.cmd[0], "--version")
	if m := manifestEngine(f.engine); m != nil {
		cmd.Env = m.environ(m.homeFor(credsPath), os.Environ())
	}
	cmd.WaitDelay = 5 * time.Second
	out, err := cmd.Output()
	w := strings.Fields(string(out))
	if err != nil || len(w) == 0 {
		return ""
	}
	return w[len(w)-1]
}
