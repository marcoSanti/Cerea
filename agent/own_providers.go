package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	backendopencode "galopin/internal/backend/opencode"
	"galopin/internal/decide"
	"galopin/internal/policy"
)

// inferOwnProviders reads an opencode computer's choice to keep opencode's own providers
// from the opencode.json enroll wrote, when policy.json does not say (paired before it
// was recorded): no enabled_providers key means they were kept. Read only, and only from
// galopin's own file for this pairing: a missing, unreadable or foreign one says nothing,
// and neither does one outside the protected folders (agents could write it).
func inferOwnProviders(pol *policy.Policy, creds *credentials, protected decide.Protected) {
	if pol.AllowEngineProviders != nil || creds == nil || creds.Engine != "" ||
		creds.Mode == modeConnectors || creds.OpencodeConfig == "" || creds.ShimSecret == "" {
		return
	}
	path, err := filepath.EvalSymlinks(creds.OpencodeConfig)
	if err != nil {
		return
	}
	if _, own := protected.OwnHit(decide.Request{Key: "read", Patterns: []string{path}}); !own {
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	cfg := parseOpencodeJSON(raw)
	var providers map[string]struct {
		Options struct {
			APIKey string `json:"apiKey"`
		} `json:"options"`
	}
	// The proxy secret of this pairing marks the file as the one enroll wrote.
	if cfg == nil || json.Unmarshal(cfg["provider"], &providers) != nil ||
		providers[policy.GatewayProviderID].Options.APIKey != creds.ShimSecret {
		return
	}
	if _, listed := cfg["enabled_providers"]; listed {
		return
	}
	kept := true
	pol.AllowEngineProviders = &kept
}

// loadMachinePolicy is policy.json as `run` and `policy show` read it: with what an older
// one leaves to the pairing's opencode.json. creds may be nil.
func loadMachinePolicy(stateDir string, creds *credentials) (policy.Policy, error) {
	pol, err := policy.Load(filepath.Join(stateDir, policyFileName))
	if err == nil {
		home, _ := os.UserHomeDir()
		inferOwnProviders(&pol, creds, decide.NewProtected(home, stateDir))
		if creds != nil && creds.Mode != modeConnectors && !goesTogether(creds.Engine, pol) {
			pol.ProjectConfig = policy.TerminalDenied
			fmt.Fprintln(os.Stderr, "warning: project config is ignored on this computer because opencode's own providers are kept. "+
				"'galopin policy set --no-project-config' makes that permanent; to load it instead, enroll again without --allow-opencode-provider.")
		}
	}
	return pol, err
}

// ignoreUnpinnedProjectConfig turns project config off for this run when the opencode.json
// opencode starts with has no provider allowlist: opencode is started that way then, and what
// galopin reports has to match.
func ignoreUnpinnedProjectConfig(pol *policy.Policy, configPath string, logf func(string, ...any)) {
	if !pol.ProjectConfigAllowed() || backendopencode.PinsProviders(configPath) {
		return
	}
	pol.ProjectConfig = policy.TerminalDenied
	logf("warning: project config is ignored: opencode's config (%s) does not limit it to the gateway's provider", cmp.Or(configPath, "none"))
}

// goesTogether is enroll's rule that opencode's own providers and a repo's project config are
// not combined, judged on the settings a computer holds and not on one command's flags. The
// other engines do not take providers from a repo.
func goesTogether(engine string, pol policy.Policy) bool {
	opencode := engine == "" || engine == engineOpencode
	return !(opencode && pol.OwnProviders() && pol.ProjectConfigAllowed())
}

// errKeptProjectConfig refuses --allow-opencode-provider where project config stays on from an
// earlier enroll.
var errKeptProjectConfig = errors.New("--allow-opencode-provider cannot be combined with project config, which is on from an earlier enroll of this computer. " +
	"Run 'galopin policy set --no-project-config' first, then enroll again")
