package main

import (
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
