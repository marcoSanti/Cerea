package main

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// stubVibeSignIn answers for this computer's keyring, and for the list of models of the
// account in it (the usual ones).
func stubVibeSignIn(t *testing.T, s vibeSignIn) {
	t.Helper()
	old := findVibeSignIn
	findVibeSignIn = func(string, []string) vibeSignIn { return s }
	t.Cleanup(func() { findVibeSignIn = old })
	stubVibeOwnModels(t, usualVibeOwn(s.ok))
}

func TestVibeSignInFromTheKeyringState(t *testing.T) {
	signedIn, empty := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(signedIn, ".vibe"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(signedIn, ".vibe", "oidc_tokens.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		state     string
		display   bool
		home      string
		ok, files bool
		why       bool
	}{
		{"yes", false, empty, true, false, false},
		// a computer with a keyring stays on its keyring, whatever ~/.vibe holds
		{"no", false, signedIn, false, false, false},
		{"absent", true, signedIn, true, true, false},
		{"absent", false, empty, false, true, false},
		{"locked", false, signedIn, true, true, false},
		{"locked-item", false, signedIn, false, false, true},
		{"locked-item", false, empty, false, false, true},
		{"locked-item", true, signedIn, false, false, true},
		{"locked", true, signedIn, false, false, true},
		{"unknown", false, signedIn, false, false, true},
	} {
		s := linuxVibeSignIn(c.state, c.display, c.home)
		if s.ok != c.ok || s.files != c.files || (s.why != "") != c.why {
			t.Errorf("%+v: got %+v", c, s)
		}
	}
}

func TestVibeSignInFileReadsOnlyWhetherAKeyIsThere(t *testing.T) {
	for body, want := range map[string]bool{
		"MISTRAL_API_KEY='abc'\n":         true,
		"export MISTRAL_API_KEY=abc\n":    true,
		"A=1\nMISTRAL_API_KEY=\"\"\n":     false,
		"#MISTRAL_API_KEY=abc\nOTHER=1\n": false,
		"MISTRAL_API_KEY_OLD=abc\n":       false,
	} {
		home := t.TempDir()
		if err := os.MkdirAll(filepath.Join(home, ".vibe"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(home, ".vibe", ".env"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := vibeSignInFile(home); got != want {
			t.Errorf("%q: %v", body, got)
		}
	}
}

func TestMacVibeSignInAsksOnlyForExistence(t *testing.T) {
	for _, c := range []struct {
		name string
		find func(service, user string) (int, error)
		ok   bool
		why  bool
	}{
		{"account", func(s, _ string) (int, error) { return 0, nil }, true, false},
		{"old key name", func(s, _ string) (int, error) {
			if s == "vibe" {
				return 0, nil
			}
			return 44, nil
		}, true, false},
		{"none", func(string, string) (int, error) { return 44, nil }, false, false},
		{"broken", func(string, string) (int, error) { return 51, nil }, false, true},
		{"no answer", func(string, string) (int, error) { return 0, errors.New("x") }, false, true},
	} {
		if s := macVibeSignIn(c.find); s.ok != c.ok || (s.why != "") != c.why {
			t.Errorf("%s: %+v", c.name, s)
		}
	}
}

func TestVibeSignInEnvOnlyWithoutAKeyring(t *testing.T) {
	home := t.TempDir()
	base := []string{"A=1", "PYTHONPATH=/mine", "PYTHON_KEYRING_BACKEND=x"}
	if got, err := (vibeSignIn{ok: true}).env(home, base); err != nil || !slices.Equal(got, base) {
		t.Fatalf("with a keyring: %v %v", got, err)
	}
	got, err := (vibeSignIn{files: true}).env(home, base)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(home, "keyring")
	want := []string{"A=1", "PYTHONPATH=" + dir + ":/mine", "PYTHON_KEYRING_BACKEND=galopin_vibe_file_keyring.Keyring"}
	if !slices.Equal(got, want) {
		t.Errorf("env = %v, want %v", got, want)
	}
	if fi, err := os.Stat(filepath.Join(dir, "galopin_vibe_file_keyring.py")); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("module: %v %v", fi, err)
	}
}

func TestVibeSignInMissingSaysHow(t *testing.T) {
	if m := (vibeSignIn{files: true}).missing(); !strings.Contains(m, "galopin launch vibe -- --setup") || !strings.Contains(m, "~/.vibe") {
		t.Error(m)
	}
	if m := (vibeSignIn{why: "it is locked"}).missing(); !strings.Contains(m, "it is locked") {
		t.Error(m)
	}
}

// A config left by a failed model refresh offers nothing of Mistral without a sign-in.
func TestDropVibeMistralFromAnOldConfig(t *testing.T) {
	home := t.TempDir()
	gw := []gatewayModel{{ID: "alpha", ContextWindow: 50000}, {ID: "mistral-5-nano", ContextWindow: 50000}}
	creds := &credentials{ShimPort: 1, ShimSecret: "s"}
	path := filepath.Join(home, "config.toml")
	if err := writeVibeEngineConfigWith(home, creds, gw, usualVibeOwn(true), true); err != nil {
		t.Fatal(err)
	}
	if err := dropVibeMistral(home); err != nil {
		t.Fatal(err)
	}
	entries, _ := vibeConfigEntries(home)
	var ids []string
	for _, e := range entries {
		ids = append(ids, e.alias)
	}
	if !slices.Equal(ids, []string{"alpha", "mistral-5-nano"}) {
		t.Errorf("models left: %v", ids)
	}
	b, _ := os.ReadFile(path)
	if !strings.Contains(string(b), `allowed_models = ["alpha", "mistral-5-nano"]`) || !strings.Contains(string(b), "[tools.web_search]\npermission = \"never\"") {
		t.Errorf("config:\n%s", b)
	}
	if err := dropVibeMistral(t.TempDir()); err != nil {
		t.Errorf("no config: %v", err)
	}
}
