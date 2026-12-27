package main

import (
	"path/filepath"
	"testing"

	"galopin/internal/decide"
)

// What may be read but not changed is protected from a rollback, which asks
// this predicate before it writes a path.
func TestDiffProtectCoversTheReadableVibeSkills(t *testing.T) {
	t.Setenv("VIBE_HOME", "")
	home := t.TempDir()
	protect := diffProtect(decide.NewProtected(home, filepath.Join(home, "state")))
	if !protect("/work", filepath.Join(home, ".vibe", "skills", "a", "SKILL.md")) {
		t.Error("a rollback may write into ~/.vibe/skills")
	}
}
