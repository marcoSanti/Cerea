package main

import (
	"encoding/json"
	"os"

	"galopin/internal/policy"
)

// inferOwnProviders reads an opencode computer's choice to keep opencode's own providers
// from the opencode.json enroll wrote, when policy.json does not say (paired before it
// was recorded): no enabled_providers key means they were kept. Read only, and only from
// galopin's own file for this pairing: a missing, unreadable or foreign one says nothing.
func inferOwnProviders(pol *policy.Policy, creds *credentials) {
	if pol.AllowEngineProviders != nil || creds == nil || creds.Engine != "" ||
		creds.Mode == modeConnectors || creds.OpencodeConfig == "" || creds.ShimSecret == "" {
		return
	}
	raw, err := os.ReadFile(creds.OpencodeConfig)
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
