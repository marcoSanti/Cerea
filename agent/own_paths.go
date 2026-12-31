package main

import (
	"errors"
	"galopin/internal/decide"
	"galopin/internal/filesconn"
	"io/fs"
	"os"
	"path/filepath"
)

// ownPaths is every folder and file of galopin's own that cerea-files must keep
// out of its shared folders: this pairing's state, the default and the desktop
// app's ones (other pairings), what an older galopin left beside opencode's
// config, and galopin's temporary files.
func ownPaths(stateDir, credsPath, mcpPath string) []string {
	out := []string{stateDir, mcpPath, appPairingDir()}
	if credsPath != "" {
		out = append(out, credsPath, gooseRootFor(credsPath), vibeHomeFor(credsPath))
		// A desktop app's other profile: <app data>/profiles/<id>/galopin.
		dir := filepath.Dir(credsPath)
		if profiles := filepath.Dir(filepath.Dir(dir)); filepath.Base(dir) == "galopin" && filepath.Base(profiles) == "profiles" {
			out = append(out, profiles)
		}
	}
	if d, err := defaultStateDir(); err == nil {
		out = append(out, d)
	}
	if d, err := legacyStateDir(); err == nil {
		for name := range legacyFileNames {
			out = append(out, filepath.Join(d, name))
		}
	}
	// The desktop app's profiles, each with a galopin folder.
	if d, err := os.UserConfigDir(); err == nil {
		out = append(out, filepath.Join(d, "Cerea", "profiles"), filepath.Join(d, "cerea-desktop", "profiles"))
	}
	if d, err := os.UserCacheDir(); err == nil {
		out = append(out, filepath.Join(d, "galopin"))
	}
	if d := os.Getenv("XDG_RUNTIME_DIR"); filepath.IsAbs(d) {
		out = append(out, filepath.Join(d, "galopin"))
	}
	return out
}

// ownFile reports whether abs is one of galopin's own files (its state, credentials and
// sign-ins), also through a link. These are refused in every file operation, whatever else
// the user may see (ADR 0180).
func (mc *machine) ownFile(workspace, abs string) bool {
	return mc.ownMatcher(workspace)(abs)
}

// ownIn is ownFile for the workspace-relative paths of one file operation.
func (mc *machine) ownIn(workspace string) func(rel string) bool {
	own := mc.ownMatcher(workspace)
	return func(rel string) bool { return own(filepath.Join(workspace, filepath.FromSlash(rel))) }
}

func (mc *machine) ownMatcher(workspace string) func(abs string) bool {
	reaches := filesconn.Matcher(mc.ownPaths)
	return func(abs string) bool {
		// A link to nothing has nothing to read; reaches would count it, unable to say where it leads.
		if info, err := os.Lstat(abs); err == nil && info.Mode()&os.ModeSymlink != 0 {
			if _, err := os.Stat(abs); errors.Is(err, fs.ErrNotExist) {
				return false
			}
		}
		if reaches(abs) {
			return true
		}
		_, hit := mc.protected.OwnHit(decide.Request{Key: "read", Patterns: []string{abs}, Workspace: workspace})
		return hit
	}
}
