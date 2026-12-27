package main

// The native Cerea app for Mac keeps its own pairing, in its own folder. A
// Terminal 'enroll' adds coding agents to that pairing rather than making a
// second one, so the Mac stays one entry in Cerea, and later commands find it
// there without --creds. Everything here does nothing anywhere but on a Mac.

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
)

// appPairingDir is the folder the app keeps its galopin folders in, "" where
// there is no such app. A variable so tests can point it elsewhere.
var appPairingDir = func() string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, "Library", "Application Support", "org.cerea.app.native", "computer")
}

// appConfirm asks before the app's galopin is stopped; a variable for tests.
var appConfirm = confirmYesNo

type appPairing struct {
	path  string
	creds *credentials
}

// usablePairing loads the pairing at credsPath, unless it cannot be read or
// its computer was revoked.
func usablePairing(credsPath string) (*credentials, bool) {
	creds, err := loadCredentials(credsPath)
	if err != nil || revokedAt("", credsPath) {
		return nil, false
	}
	return creds, true
}

// appPairings lists the app's usable pairings: galopin/, and galopin-<hash>/
// for another account or server. None for a galopin the app itself runs, which
// is always told its --creds.
func appPairings() []appPairing {
	root := appPairingDir()
	if root == "" || os.Getenv(desktopAppEnv) != "" {
		return nil
	}
	// Not filepath.Glob: a home folder may hold a pattern character.
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var out []appPairing
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), "galopin") {
			continue
		}
		path := filepath.Join(root, e.Name(), credentialsFileName)
		if creds, ok := usablePairing(path); ok {
			out = append(out, appPairing{path, creds})
		}
	}
	return out
}

// pickCredsPath is the credential file a command other than enroll uses when
// --creds is not given: the default one, or the app's when the default folder
// has no usable pairing and exactly one of the app's has coding agents. With
// --state-dir the caller has its own layout, and the default stands.
func pickCredsPath(stateDirFlag string) (string, error) {
	def, err := defaultCredsPath()
	if err != nil || stateDirFlag != "" {
		return def, err
	}
	if _, ok := usablePairing(def); ok {
		return def, nil
	}
	var agents []string
	for _, p := range appPairings() {
		if p.creds.Mode != modeConnectors {
			agents = append(agents, p.path)
		}
	}
	if len(agents) == 1 {
		return agents[0], nil
	}
	return def, nil
}

// resolveCredsPath is pickCredsPath after a pre-galopin install's files have
// been moved to the default folder.
func resolveCredsPath() (string, error) {
	if err := migrateLegacyState(); err != nil {
		return "", err
	}
	return pickCredsPath("")
}

// appPairingForEnroll is the app pairing a Terminal enroll (for coding agents,
// with no --creds) adds them to, or "" to enroll into the default folder as
// usual. cerea is the address given, "" for none.
func appPairingForEnroll(defaultPath, cerea string) (string, error) {
	if _, ok := usablePairing(defaultPath); ok {
		return "", nil
	}
	var found []appPairing
	for _, p := range appPairings() {
		if cerea == "" || sameCereaOrigin(cerea, p.creds.CereaOrigin) {
			found = append(found, p)
		}
	}
	switch {
	case len(found) == 0:
		return "", nil
	case len(found) > 1:
		paths := make([]string, len(found))
		for i, p := range found {
			paths[i] = "  " + p.path
		}
		return "", fmt.Errorf("the Cerea app has several pairings on this Mac:\n%s\nrun enroll again with --creds and the one you want", strings.Join(paths, "\n"))
	case found[0].creds.Mode != modeConnectors:
		return "", fmt.Errorf("the Cerea app's entry for this Mac already has coding agents: change them in the app, under This Mac. To make a separate entry instead, run enroll with --creds %q", defaultPath)
	}
	return found[0].path, nil
}

const quitAppAndRetry = "quit the Cerea app, then enroll again"

// stopAppGalopin takes over the lock of the app pairing enroll chose, whose
// refusal is given: after a yes (or with --yes) it asks the app's galopin to
// stop and waits for it to let go.
func stopAppGalopin(credsPath string, refused error, yes bool) (func(), error) {
	var busy *alreadyRunningError
	if !errors.As(refused, &busy) {
		return nil, refused
	}
	if busy.pid <= 1 {
		return nil, fmt.Errorf("cannot enroll: the Cerea app's galopin is running; %s", quitAppAndRetry)
	}
	if !yes && !appConfirm("The Cerea app is running galopin. Stop it while you sign in? [y/N] ") {
		return nil, fmt.Errorf("cannot enroll while the Cerea app's galopin is running: %s", quitAppAndRetry)
	}
	// The question may have waited a long time: look at the holder again, so
	// that only the process asked about is signalled.
	unlock, err := lockInstance(credsPath)
	if err == nil {
		return unlock, nil
	}
	var now *alreadyRunningError
	if !errors.As(err, &now) {
		return nil, err
	}
	if now.pid != busy.pid {
		return nil, fmt.Errorf("cannot enroll: another galopin started meanwhile; %s", quitAppAndRetry)
	}
	proc, err := os.FindProcess(busy.pid)
	if err == nil {
		err = proc.Signal(syscall.SIGTERM)
	}
	// A process already gone is what was wanted: the lock below tells.
	if err != nil && !errors.Is(err, os.ErrProcessDone) {
		return nil, fmt.Errorf("cannot stop the Cerea app's galopin (%v): %s", err, quitAppAndRetry)
	}
	unlock, err = lockInstanceFor(credsPath, "", instanceLockGrace)
	if err != nil {
		return nil, fmt.Errorf("cannot enroll: the Cerea app's galopin did not stop; %s", quitAppAndRetry)
	}
	return unlock, nil
}

// checkAppAccount refuses, before anything is saved, a sign-in that would turn
// the app's pairing into another computer or another account.
func checkAppAccount(credsPath, issuer, cerea string, tokens *tokenSet) error {
	next := &credentials{Issuer: issuer, CereaOrigin: strings.TrimSuffix(cerea, "/")}
	if !keepsMachineID(credsPath, next) {
		return fmt.Errorf("this sign-in does not match the Cerea app's pairing (another Cerea or sign-in server), so nothing was changed")
	}
	prev, err := loadCredentials(credsPath)
	if err != nil {
		return err
	}
	was, is := jwtSub(prev.AccessToken), jwtSub(tokens.AccessToken)
	if was != "" && is != "" && was != is {
		return fmt.Errorf("you signed in as another account than the one the Cerea app uses, so nothing was changed: enroll again and sign in with the app's account")
	}
	return nil
}

// refuseAppPairingService: a service running 'galopin run' with no --creds or
// --state-dir would, when that resolves to the app's pairing, run a second
// galopin beside the app's.
func refuseAppPairingService(runArgs []string) error {
	if appPairingDir() == "" {
		return nil
	}
	for _, a := range runArgs {
		name, _, _ := strings.Cut(strings.TrimLeft(a, "-"), "=")
		if strings.HasPrefix(a, "-") && (name == "creds" || name == "state-dir") {
			return nil
		}
	}
	path, err := resolveCredsPath()
	if err != nil {
		return err
	}
	def, err := defaultCredsPath()
	if err != nil || path == def {
		return err
	}
	return fmt.Errorf("the Cerea app already runs galopin for this Mac, so no service was installed: keep the app running instead")
}
