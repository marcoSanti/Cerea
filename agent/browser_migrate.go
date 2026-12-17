package main

import (
	"encoding/json"
	"os"
	"path/filepath"

	"galopin/internal/mcpconn"
)

// Moving a computer from the retired runtime ("cerea-browser", the `browse` tool's own browser) to
// Playwright (ADR 0144). It runs at the end of `galopin browser setup`, which the desktop app calls
// at pairing and at every start that finds the old entry, and which a user can run by hand.
//
// What happens:
//   - the "cerea-browser" entry in mcp.json is replaced by "cerea-playwright" (headless or with a
//     window as the old entry was);
//   - the old runtime (its bundle and its playwright-core install) and its approval key are deleted;
//   - the old profile, with its logins, is moved to the new engine's profile when that does not
//     exist yet. Both are Chromium profiles, and the new engine starts the same Chrome or Chromium
//     as the old, so cookies stay readable. When the app's own browser is used (connect mode) the
//     old standalone profile is not used and is left where it is.

// legacyConnectFile is the endpoint file the retired runtime's connect mode recorded in
// browser.json, "" when there is none.
func legacyConnectFile(p browserPaths) string {
	b, err := os.ReadFile(p.oldInfo)
	if err != nil {
		return ""
	}
	var info struct {
		ConnectFile string `json:"connectFile"`
	}
	if json.Unmarshal(b, &info) != nil {
		return ""
	}
	return info.ConnectFile
}

// legacyEntry returns the retired runtime's entry in mcp.json, or nil.
func (e *browserEnv) legacyEntry() *mcpconn.Entry {
	entries, err := mcpconn.Load(e.mcpPath, os.LookupEnv)
	if err != nil {
		return nil
	}
	for _, en := range entries {
		if en.Name == legacyBrowserConnectorName {
			return en
		}
	}
	return nil
}

// dropLegacyEntry removes the retired entry: one browser at a time. Not finding it is the normal case.
func (e *browserEnv) dropLegacyEntry() {
	removed, err := editMcpServers(e.mcpPath, legacyBrowserConnectorName, nil)
	if err != nil {
		e.say("Could not remove the %q entry from %s: %v", legacyBrowserConnectorName, e.mcpPath, err)
		return
	}
	if removed {
		e.say("Replaced the retired local connector %q (Playwright is the browser now).", legacyBrowserConnectorName)
	}
}

// hasLegacyBrowser reports whether anything of the retired runtime is on this computer.
func (e *browserEnv) hasLegacyBrowser(p browserPaths) bool {
	if e.legacyEntry() != nil {
		return true
	}
	for _, path := range []string{p.oldRuntime, p.oldKey, p.oldInfo} {
		if _, err := os.Stat(path); err == nil {
			return true
		}
	}
	return false
}

// migrateLegacyBrowser finishes the move after the new engine is installed. wasEnabled is whether
// the old entry was in mcp.json: then the new one is enabled in its place.
func migrateLegacyBrowser(env *browserEnv, f browserFlags, p browserPaths, old *mcpconn.Entry) error {
	desktop := false
	if pw, err := readPlaywrightInfo(p); err == nil && pw.ConnectFile != "" {
		desktop = true
	}
	if !desktop {
		if _, err := os.Stat(p.oldProfile); err == nil {
			if _, err := os.Stat(p.pwProfile); err != nil {
				if err := os.Rename(p.oldProfile, p.pwProfile); err == nil {
					// A browser killed with its profile open leaves its lock files behind.
					for _, lock := range []string{"SingletonLock", "SingletonCookie", "SingletonSocket"} {
						_ = os.Remove(filepath.Join(p.pwProfile, lock))
					}
					env.say("Moved your logins from the old browser's profile to %s.", p.pwProfile)
				} else {
					env.say("Could not move the old profile (%v); its logins stay in %s and the new browser starts with a fresh profile.", err, p.oldProfile)
				}
			} else {
				env.say("The old browser's profile %s is kept beside the new one (its logins are not used).", p.oldProfile)
			}
		}
	} else if _, err := os.Stat(p.oldProfile); err == nil {
		env.say("The app's own browser is used: logins you made in the retired standalone browser are not carried over (profile kept at %s; --remove-profile on 'galopin browser disable' deletes it).", p.oldProfile)
	}
	if old != nil {
		// Headless or with a window, as it was.
		for _, a := range old.Args {
			if a == "--headless" && !f.headed {
				f.headless = true
			}
			if a == "--headed" && !f.headless {
				f.headed = true
			}
		}
		if err := playwrightEnable(env, f); err != nil {
			return err
		}
	}
	_ = os.RemoveAll(p.oldRuntime)
	_ = os.Remove(p.oldKey)
	_ = os.Remove(p.oldInfo)
	env.say("Removed the retired browser runtime.")
	return nil
}
