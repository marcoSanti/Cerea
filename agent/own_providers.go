package main

import (
	"encoding/json"
	"os"
	"path/filepath"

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
	}
	return pol, err
}
