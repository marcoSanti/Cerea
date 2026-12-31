// Package delegation is galopin's delegation skill: procedure for the model,
// shipped beside the coordination tools and only ever with them, the same text
// for every agent (ADR 0180). A skill is a folder holding SKILL.md, named as its
// frontmatter says. It teaches only what the tools, and for opencode its own
// task tool, do today.
package delegation

import (
	_ "embed"
	"os"
	"path/filepath"

	"galopin/internal/fsutil"
)

// Name is the skill's folder and frontmatter name.
const Name = "delegation"

//go:embed SKILL.md
var text []byte

// Install writes the skill into an agent's skills folder.
func Install(skillsDir string) error {
	dir := filepath.Join(skillsDir, Name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(filepath.Join(dir, "SKILL.md"), text, 0o600)
}

// Remove takes it out again, for an agent that has not got the tools.
func Remove(skillsDir string) error {
	return os.RemoveAll(filepath.Join(skillsDir, Name))
}
