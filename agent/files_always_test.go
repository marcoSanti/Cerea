package main

import (
	"os"
	"path/filepath"
	"testing"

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
