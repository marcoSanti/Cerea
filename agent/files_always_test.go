package main

import (
	"os"
	"path/filepath"
	"testing"

	"galopin/internal/files"
	"galopin/internal/policy"
)

// oldOffPolicy is what an older galopin wrote for --no-files --no-file-write,
// loaded as `run` loads it: the two settings are ignored now.
func oldOffPolicy(t *testing.T) policy.Policy {
	t.Helper()
	path := filepath.Join(t.TempDir(), policyFileName)
	body := `{"permission":{},"workspaceRoots":[],"allowFreeModels":false,"files":"off","fileWrite":"denied","terminal":"denied"}`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	pol, err := policy.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	return pol
}

// Vibe's Mistral sign-in, kept in files where there is no system keyring, is
// hidden in a workspace that holds ~/.vibe; a project's own .env is not.
func TestVibesSignInFilesAreHidden(t *testing.T) {
	deny := policy.Default().EffectiveFileDeny()
	for rel, hidden := range map[string]bool{
		".vibe/oidc_tokens.json": true, "home/me/.vibe/.env": true,
		".env": false, "app/.env": false, ".vibe/config.toml": false,
	} {
		if got := files.MatchDeny(deny, rel); got != hidden {
			t.Errorf("%s: hidden = %v, want %v", rel, got, hidden)
		}
	}
}
