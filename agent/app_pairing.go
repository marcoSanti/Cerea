package main

// The native Cerea app for Mac keeps its own pairing, in its own folder. A
// Terminal 'enroll' adds coding agents to that pairing rather than making a
// second one, so the Mac stays one entry in Cerea, and later commands find it
// there without --creds. Everything here does nothing anywhere but on a Mac.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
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

// pickCredsPath is the credential file a command other than enroll, run and
// serve uses when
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
	return found[0].path, appMidChange(found[0].path)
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

// appMidChange refuses while the app keeps a copy of the pairing beside it: it
// is changing the pairing itself, and may put the copy back over an enroll.
func appMidChange(credsPath string) error {
	if fileExists(filepath.Join(filepath.Dir(credsPath), "before-switch", credentialsFileName)) {
		return errors.New("the Cerea app is in the middle of changing this Mac's connection: finish or cancel that in the app, then enroll again")
	}
	return nil
}

// appAccount checks, before the sign-in, that this enroll keeps the app's entry
// (keepsMachineID), and returns the account the app is signed in with. An
// account that cannot be told is refused: the folders the app shares would
// otherwise go to whoever signs in next.
func appAccount(ctx context.Context, credsPath string, doc *discovery, issuer, cerea string) (string, error) {
	if err := appMidChange(credsPath); err != nil {
		return "", err
	}
	next := &credentials{Issuer: issuer, CereaOrigin: strings.TrimSuffix(cerea, "/")}
	if !keepsMachineID(credsPath, next) {
		return "", errors.New("the Cerea app's pairing is not one coding agents can be added to with this Cerea and sign-in server, so nothing was changed")
	}
	creds, err := loadCredentials(credsPath)
	if err != nil {
		return "", err
	}
	if creds.needsRefresh(time.Now()) {
		if err := refreshCredential(credsPath, creds); err != nil {
			return "", fmt.Errorf("cannot tell which account the Cerea app is signed in with (%w): check in the app that this Mac is connected, then enroll again", err)
		}
	}
	account, err := accountOf(ctx, doc, creds.AccessToken)
	if err != nil {
		return "", fmt.Errorf("cannot tell which account the Cerea app is signed in with (%w), so nothing was changed", err)
	}
	return account, nil
}

// checkSameAccount refuses, before anything is saved, a sign-in with another
// account than the app's.
func checkSameAccount(ctx context.Context, doc *discovery, account string, tokens *tokenSet) error {
	is, err := accountOf(ctx, doc, tokens.AccessToken)
	if err != nil {
		return fmt.Errorf("cannot tell which account you signed in with (%w), so nothing was changed", err)
	}
	if is != account {
		return errors.New("you signed in as another account than the one the Cerea app uses, so nothing was changed: enroll again and sign in with the app's account")
	}
	return nil
}

// accountOf is the subject the sign-in server knows a token's account by. It is
// asked for (OpenID Connect userinfo), because an access token need not be a
// JWT; the token's own claim serves only where the server has no userinfo.
func accountOf(ctx context.Context, doc *discovery, accessToken string) (string, error) {
	if doc.UserinfoEndpoint == "" {
		if sub := jwtSub(accessToken); sub != "" {
			return sub, nil
		}
		return "", errors.New("the sign-in server does not say")
	}
	u, err := url.Parse(doc.UserinfoEndpoint)
	if err != nil || (u.Scheme != "https" && !(u.Scheme == "http" && isLoopbackHost(u.Hostname()))) {
		return "", errors.New("the sign-in server's userinfo address is not https")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	client := *httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("the sign-in server answered HTTP %d", resp.StatusCode)
	}
	var who struct {
		Sub string `json:"sub"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<10)).Decode(&who); err != nil || who.Sub == "" {
		return "", errors.New("the sign-in server's answer names no account")
	}
	return who.Sub, nil
}

// errAppRunsGalopin answers run and serve without --creds when only the app
// has a usable pairing: a second galopin on it would compete with the app's.
var errAppRunsGalopin = errors.New("the Cerea app runs galopin for this Mac: open the app instead")

// refuseBesideApp is errAppRunsGalopin when credsPath, the default, is not
// there and the app's pairing is what other commands use.
func refuseBesideApp(credsPath string) error {
	if fileExists(credsPath) {
		return nil
	}
	if path, err := pickCredsPath(""); err != nil || path == credsPath {
		return err
	}
	return errAppRunsGalopin
}

// inAppPairing reports whether credsPath is one of the app's.
func inAppPairing(credsPath string) bool {
	root := appPairingDir()
	return root != "" && filepath.Dir(filepath.Dir(credsPath)) == root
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
