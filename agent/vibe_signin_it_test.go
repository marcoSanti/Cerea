package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// signInScript drives the pinned Vibe's own credential store: what `vibe --setup` and a
// sign-in inside Vibe call to keep an account, with tokens that are no tokens.
const signInScript = `
import sys, time
from vibe.setup.auth._oidc_config import OidcConfig
from vibe.setup.auth._oidc_credentials import OidcCredentialStore, OidcTokens
from vibe.setup.auth._oidc_runtime import read_stored_oidc_tokens
from vibe.utils.keyring import get_api_key_from_keyring, set_api_key_in_keyring
what, value = sys.argv[1], (sys.argv + [""])[2]
if what == "sign-in":
    c = OidcConfig.from_env()
    OidcCredentialStore()._save(OidcTokens(issuer=c.issuer, client_id=c.client_id, audience=c.audience, subject="s",
        access_token=value, refresh_token="r", id_token="i", expires_at=time.time() + 3600))
elif what == "account":
    t = read_stored_oidc_tokens()
    print(t.access_token.get_secret_value() if t else "none")
elif what == "locks":
    from vibe.setup.auth import _oidc_credentials as c
    print(c._cross_process_refresh_lock_path(), c._cross_process_lock_path())
elif what == "key":
    set_api_key_in_keyring("MISTRAL_API_KEY", value)
elif what == "read-key":
    print(get_api_key_from_keyring("MISTRAL_API_KEY"))
elif what == "delete-key":
    from vibe.setup.auth.api_key_persistence import remove_stored_api_key
    print(remove_stored_api_key("MISTRAL_API_KEY"))
elif what == "sign-out":
    OidcCredentialStore()._take_all_locked()
`

// One sign-in on a computer with no keyring: made in the user's own Vibe or in one of
// galopin's, it is found by all of them, after a restart too, in a file only the user opens.
func TestVibeSignInIsSharedWithoutAKeyringIT(t *testing.T) {
	bin := vibeITBin(t)
	python := vibePython(bin)
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("VIBE_HOME", "")
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "")
	t.Setenv("DISPLAY", "")
	t.Setenv("WAYLAND_DISPLAY", "")
	run := func(env []string, args ...string) string {
		t.Helper()
		cmd := exec.Command(python, append([]string{"-c", signInScript}, args...)...)
		cmd.Env = env
		var stderr strings.Builder
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("%v: %v\n%s", args, err, stderr.String())
		}
		return strings.TrimSpace(string(out))
	}
	own := func() []string { return append(vibeEnv("x", os.Environ()), "VIBE_HOME="+filepath.Join(home, ".vibe")) }
	galopins := func() []string { // a Vibe home of its own, new each time
		t.Helper()
		vh := t.TempDir()
		s := sessionVibeSignIn(vh)
		if !s.files {
			t.Fatalf("sign-in = %+v, want it in files", s)
		}
		env, err := s.env(vh, vibeEnv(vh, os.Environ()))
		if err != nil {
			t.Fatal(err)
		}
		return env
	}
	signedIn := func() bool { return sessionVibeSignIn(t.TempDir()).ok }

	if signedIn() || run(galopins(), "account") != "none" {
		t.Fatal("signed in before anything")
	}
	// inside `galopin launch vibe`
	run(galopins(), "sign-in", "made-in-launch")
	file := filepath.Join(home, ".vibe", "oidc_tokens.json")
	if fi, err := os.Stat(file); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("%s: %v %v", file, fi, err)
	}
	if !signedIn() || run(galopins(), "account") != "made-in-launch" || run(own(), "account") != "made-in-launch" {
		t.Error("the sign-in made in launch is not found by a session or the user's own Vibe")
	}
	// `vibe --setup` in the user's own Vibe
	run(own(), "sign-in", "made-in-own")
	if got := run(galopins(), "account"); got != "made-in-own" {
		t.Errorf("a session finds %q", got)
	}
	// an API key saved in galopin's Vibe goes to the user's own .env and is found again
	run(galopins(), "key", "not-a-key")
	if got := run(galopins(), "read-key"); got != "not-a-key" {
		t.Errorf("API key = %q", got)
	}
	if fi, err := os.Stat(filepath.Join(home, ".vibe", ".env")); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf(".env: %v %v", fi, err)
	}
	if got := run(galopins(), "delete-key"); got != "True" || run(galopins(), "read-key") != "None" {
		t.Errorf("signing out of the API key said %q", got)
	}
	// they take turns at refreshing it
	if a, b := run(own(), "locks"), run(galopins(), "locks"); a != b || !strings.Contains(a, filepath.Join(home, ".vibe")) {
		t.Errorf("locks differ:\n%s\n%s", a, b)
	}
	// signing out in one signs out of all
	run(galopins(), "sign-out")
	if signedIn() || run(own(), "account") != "none" {
		t.Error("still signed in after signing out")
	}
}
