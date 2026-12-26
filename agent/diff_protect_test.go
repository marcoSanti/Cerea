package main

import (
	"path/filepath"
	"testing"

	"galopin/internal/backend"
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

// An external_directory ask counts as a read only when galopin's adapter says a
// reading tool raised it.
func TestAskRequestMarksAReadingToolsDirectoryAsk(t *testing.T) {
	mc := &machine{}
	for tool, want := range map[string]bool{"read": true, "glob": true, "grep": true, "shell": false, "edit": false, "write": false, "patch": false, "": false} {
		req := backend.PermissionRequest{Tool: "external_directory", Metadata: map[string]any{backend.MetaSourceTool: tool}}
		if got := mc.askRequest("/work", req).ReadTool; got != want {
			t.Errorf("%q: ReadTool = %v", tool, got)
		}
	}
}
