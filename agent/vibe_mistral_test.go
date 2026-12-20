package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"galopin/internal/policy"
)

// The user's own Mistral plan for Vibe (policy.VibeMistralAccount, `enroll
// --vibe-mistral-account`, `galopin vibe login`): ADR 0089 and 0125.

func vibeTestModels() []vibeModel {
	return []vibeModel{{ID: "alpha", Display: "Alpha", Context: 50000, Images: true}, {ID: "beta", Context: 20000}}
}

// With the opt-in off the generated file is byte-for-byte the one galopin wrote before the
// option existed (testdata is that file, rendered by the code at the time).
func TestVibeConfigWithoutTheMistralOptInIsUnchanged(t *testing.T) {
	want, err := os.ReadFile("testdata/vibe-config-off.golden.toml")
	if err != nil {
		t.Fatal(err)
	}
	if got := vibeConfigTOML("127.0.0.1:41871", "sec", vibeTestModels()); got != string(want) {
		t.Errorf("config changed with the opt-in off:\n%s\nwant:\n%s", got, want)
	}
	home := filepath.Join(t.TempDir(), "vibe")
	creds := &credentials{ShimPort: 41871, ShimSecret: "sec"}
	if err := writeVibeEngineConfigWith(home, creds, []gatewayModel{{ID: "alpha", ContextWindow: 50000}}, false); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(home, "config.toml"))
	if strings.Contains(string(b), "mistral") {
		t.Errorf("Mistral in the config with the opt-in off:\n%s", b)
	}
}

func TestVibeConfigWithTheMistralOptInAddsProviderAndModels(t *testing.T) {
	home := filepath.Join(t.TempDir(), "vibe")
	creds := &credentials{ShimPort: 41871, ShimSecret: "sec"}
	if err := writeVibeEngineConfigWith(home, creds, []gatewayModel{{ID: "beta", ContextWindow: 20000}, {ID: "alpha", ContextWindow: 50000}}, true); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(home, "config.toml"))
	cfg := string(b)
	for _, want := range []string{
		`active_model = "alpha"`, // the gateway default stays the active model
		`allowed_models = ["alpha", "beta", "mistral-large-4-0", "mistral-medium-3.5"]`,
		"[[providers]]\nname = \"mistral\"\napi_base = \"https://api.mistral.ai/v1\"\napi_key_env_var = \"MISTRAL_API_KEY\"\nbrowser_auth_base_url = \"https://console.mistral.ai\"\nbrowser_auth_api_base_url = \"https://console.mistral.ai/api\"\nbackend = \"mistral\"",
		"name = \"mistral-large-4-0\"\nprovider = \"mistral\"\nalias = \"mistral-large-4-0\"",
		"name = \"mistral-vibe-cli-latest\"\nprovider = \"mistral\"\nalias = \"mistral-medium-3.5\"",
		"max_context_length = 1048576",
		"max_context_length = 262144",
	} {
		if !strings.Contains(cfg, want) {
			t.Errorf("config lacks %q:\n%s", want, cfg)
		}
	}
	// galopin's own provider is still there, and no key is written anywhere in the file.
	if !strings.Contains(cfg, `name = "galopin"`) || strings.Contains(strings.ToLower(cfg), "sk-") {
		t.Errorf("config:\n%s", cfg)
	}
	// The discovery diff (readVibeModels) sees the gateway models only.
	got, _ := readVibeModels(filepath.Join(home, "config.toml"))
	if len(got) != 2 || got["alpha"] != 50000 || got["beta"] != 20000 {
		t.Errorf("readVibeModels = %v, want the gateway's two", got)
	}
}

// A gateway model that already has one of Mistral's aliases wins: Vibe refuses duplicates.
func TestVibeMistralModelWithAGatewayAliasIsLeftOut(t *testing.T) {
	home := filepath.Join(t.TempDir(), "vibe")
	if err := writeVibeEngineConfigWith(home, &credentials{ShimPort: 1, ShimSecret: "s"}, []gatewayModel{{ID: "mistral-large-4-0", ContextWindow: 40000}}, true); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(home, "config.toml"))
	if n := strings.Count(string(b), `alias = "mistral-large-4-0"`); n != 1 {
		t.Errorf("alias mistral-large-4-0 appears %d times:\n%s", n, b)
	}
	if !strings.Contains(string(b), `alias = "mistral-medium-3.5"`) {
		t.Errorf("the other Mistral model is gone:\n%s", b)
	}
}

// ADR 0125: only entries under galopin's provider are gateway models. Mistral's are free
// models: not stamped, so the gate refuses them without --allow-free-models and offers them with it.
func TestVibeMistralModelsAreNotGatewayModels(t *testing.T) {
	home := filepath.Join(t.TempDir(), "vibe")
	if err := writeVibeEngineConfigWith(home, &credentials{ShimPort: 1, ShimSecret: "s"}, []gatewayModel{{ID: "gw", ContextWindow: 40000}}, true); err != nil {
		t.Fatal(err)
	}
	prov := vibeModelProvider(home)
	if got := prov("gw"); got != policy.GatewayProviderID {
		t.Errorf("gateway model stamped %q", got)
	}
	for _, id := range []string{"mistral-large-4-0", "mistral-medium-3.5"} {
		if got := prov(id); got != "" {
			t.Errorf("%s stamped %q: a user's own plan is not a gateway model", id, got)
		}
	}
	closed := &machine{back: vibeBackendFor(home), pol: policy.Default()}
	models, hidden, err := closed.offeredModels(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 1 || models[0].ID != "gw" || hidden != 2 {
		t.Errorf("closed machine offers %+v hidden %d, want only gw and 2 hidden", models, hidden)
	}
	pol := policy.Default()
	pol.AllowFreeModels = true
	open := &machine{back: vibeBackendFor(home), pol: pol}
	models, hidden, err = open.offeredModels(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	if hidden != 0 || len(models) != 3 {
		t.Fatalf("open machine offers %d hidden %d: %+v", len(models), hidden, models)
	}
	for _, m := range models {
		if (m.ID == "gw") != (m.ProviderID == policy.GatewayProviderID) {
			t.Errorf("%s has provider %q", m.ID, m.ProviderID)
		}
		if m.ID != "gw" && !strings.Contains(m.Label, "your Mistral plan") {
			t.Errorf("%s is labelled %q: it should say it is the user's own plan", m.ID, m.Label)
		}
	}
}

// A config rewrite (enroll, run's refresh, `models refresh`) never touches Vibe's .env.
func TestVibeConfigRewriteKeepsTheEnvFile(t *testing.T) {
	home := filepath.Join(t.TempDir(), "vibe")
	creds := &credentials{ShimPort: 1, ShimSecret: "s"}
	if err := writeVibeEngineConfigWith(home, creds, []gatewayModel{{ID: "gw"}}, true); err != nil {
		t.Fatal(err)
	}
	envPath := filepath.Join(home, vibeEnvFile)
	if err := os.WriteFile(envPath, []byte("MISTRAL_API_KEY=not-a-real-key\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, on := range []bool{true, false, true} {
		if err := writeVibeEngineConfigWith(home, creds, []gatewayModel{{ID: "gw"}, {ID: "gw2"}}, on); err != nil {
			t.Fatal(err)
		}
		b, err := os.ReadFile(envPath)
		if err != nil || string(b) != "MISTRAL_API_KEY=not-a-real-key\n" {
			t.Fatalf("after a rewrite (opt-in %v) the .env is %q, %v", on, b, err)
		}
		if fi, _ := os.Stat(envPath); fi.Mode().Perm() != 0o600 {
			t.Errorf(".env mode = %v", fi.Mode().Perm())
		}
	}
}

// The environment Vibe runs in: a MISTRAL_API_KEY in the shell is not passed on, VIBE_HOME is
// galopin's, and Vibe's keyring is off so the key lands in the .env there.
func TestVibeEnvStripsShellKeysAndSetsHomeAndNoKeyring(t *testing.T) {
	env := vibeEnv("/state/vibe", []string{"PATH=/bin", "MISTRAL_API_KEY=stray", "VIBE_HOME=/home/u/.vibe", "HOME=/home/u"})
	has := map[string]string{}
	for _, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		has[k] = v
	}
	if _, ok := has["MISTRAL_API_KEY"]; ok {
		t.Error("a shell MISTRAL_API_KEY reaches Vibe")
	}
	if has["VIBE_HOME"] != "/state/vibe" || has["VIBE_TEST_DISABLE_KEYRING"] != "1" || has["HOME"] != "/home/u" {
		t.Errorf("env = %v", has)
	}
}

func TestVibeErrorHintNamesTheSignInCommand(t *testing.T) {
	for _, msg := range []string{"Missing API key for mistral provider.", "acp: session/set_model failed: rpc error -32000: Missing API key for mistral provider."} {
		if h := vibeErrorHint(msg); !strings.Contains(h, "galopin vibe login") {
			t.Errorf("%q -> %q", msg, h)
		}
	}
	for _, msg := range []string{"Session not found: x", "Missing API key for galopin provider.", ""} {
		if h := vibeErrorHint(msg); msg != "Missing API key for galopin provider." && h != "" {
			t.Errorf("%q hinted %q", msg, h)
		}
	}
}

// ---- enroll ----

func TestEnrollVibeMistralAccountNeedsVibeAndFreeModels(t *testing.T) {
	srv := fakeEnrollServer(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("VIBE_HOME", "")
	creds := filepath.Join(t.TempDir(), "credentials.json")

	err := runEnroll(enrollArgs(srv.URL, creds, "--engine", "vibe", "--vibe-mistral-account"))
	if err == nil || !strings.Contains(err.Error(), "--allow-free-models") || !strings.Contains(err.Error(), "not billed") {
		t.Errorf("without free models: %v", err)
	}
	err = runEnroll(enrollArgs(srv.URL, creds, "--allow-free-models", "--vibe-mistral-account"))
	if err == nil || !strings.Contains(err.Error(), "--engine vibe") {
		t.Errorf("on opencode: %v", err)
	}
	err = runEnroll(enrollArgs(srv.URL, creds, "--engine", "goose", "--allow-free-models", "--vibe-mistral-account"))
	if err == nil || !strings.Contains(err.Error(), "--engine vibe") {
		t.Errorf("on goose: %v", err)
	}
	if _, statErr := os.Stat(creds); statErr == nil {
		t.Error("a refused enroll still wrote credentials")
	}
}

func TestEnrollVibeMistralAccountIsPersistedShownAndKept(t *testing.T) {
	srv := fakeEnrollServer(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("VIBE_HOME", "")
	creds := filepath.Join(t.TempDir(), "credentials.json")

	if err := runEnroll(enrollArgs(srv.URL, creds, "--engine", "vibe")); err != nil {
		t.Fatal(err)
	}
	if p := loadPol(t, creds); p.VibeMistralAccount {
		t.Fatal("the opt-in is on by default")
	}
	cfgPath := filepath.Join(vibeHomeFor(creds), "config.toml")
	if b, _ := os.ReadFile(cfgPath); strings.Contains(string(b), "mistral") {
		t.Fatalf("default enroll wrote Mistral:\n%s", b)
	}

	// A re-enroll naming only the opt-in and free models (the engine is the recorded one).
	if err := runEnroll(enrollArgs(srv.URL, creds, "--allow-free-models", "--vibe-mistral-account")); err != nil {
		t.Fatal(err)
	}
	p := loadPol(t, creds)
	if !p.VibeMistralAccount || !p.AllowFreeModels {
		t.Fatalf("policy = %+v", p)
	}
	if b, _ := os.ReadFile(cfgPath); !strings.Contains(string(b), `provider = "mistral"`) {
		t.Fatalf("no Mistral in the config:\n%s", b)
	}
	// And one that names neither keeps both (free models already on this machine count).
	if err := runEnroll(enrollArgs(srv.URL, creds)); err != nil {
		t.Fatal(err)
	}
	if p := loadPol(t, creds); !p.VibeMistralAccount || !p.AllowFreeModels {
		t.Errorf("re-enroll lost the opt-in: %+v", p)
	}
	if b, _ := os.ReadFile(cfgPath); !strings.Contains(string(b), `provider = "mistral"`) {
		t.Errorf("re-enroll rewrote the config without Mistral:\n%s", b)
	}
	// `galopin policy show` prints it.
	out, err := captureStdout(t, func() error { return runPolicyShow([]string{"--creds", creds}) })
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "vibeMistralAccount: true") {
		t.Errorf("policy show:\n%s", out)
	}
	// Switching the machine to another engine drops it (it means nothing there).
	if err := runEnroll(enrollArgs(srv.URL, creds, "--engine", "goose")); err != nil {
		t.Fatal(err)
	}
	if p := loadPol(t, creds); p.VibeMistralAccount {
		t.Errorf("the opt-in survived a switch to goose: %+v", p)
	}
}

// run's model refresh rewrites the config from the policy on disk.
func TestRefreshVibeConfigFollowsThePolicy(t *testing.T) {
	srv := fakeEnrollServer(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("VIBE_HOME", "")
	creds := filepath.Join(t.TempDir(), "credentials.json")
	if err := runEnroll(enrollArgs(srv.URL, creds, "--engine", "vibe", "--allow-free-models", "--vibe-mistral-account")); err != nil {
		t.Fatal(err)
	}
	rec, err := loadCredentials(creds)
	if err != nil {
		t.Fatal(err)
	}
	envPath := filepath.Join(vibeHomeFor(creds), vibeEnvFile)
	if err := os.WriteFile(envPath, []byte("MISTRAL_API_KEY=x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	token := func(context.Context) (string, error) { return "at", nil }
	if _, err := refreshVibeConfig(context.Background(), rec, creds, token); err != nil {
		t.Fatal(err)
	}
	cfg, _ := os.ReadFile(filepath.Join(vibeHomeFor(creds), "config.toml"))
	if !strings.Contains(string(cfg), `name = "gw-model"`) || !strings.Contains(string(cfg), `alias = "mistral-large-4-0"`) {
		t.Errorf("refreshed config:\n%s", cfg)
	}
	if _, err := os.Stat(envPath); err != nil {
		t.Errorf("the refresh removed the .env: %v", err)
	}
	// Free models off (policy reset to the defaults): the refresh drops Mistral again.
	if err := policy.Save(policyPathFor(creds), policy.Default()); err != nil {
		t.Fatal(err)
	}
	if _, err := refreshVibeConfig(context.Background(), rec, creds, token); err != nil {
		t.Fatal(err)
	}
	cfg, _ = os.ReadFile(filepath.Join(vibeHomeFor(creds), "config.toml"))
	if strings.Contains(string(cfg), "mistral") {
		t.Errorf("Mistral stayed after the opt-in went away:\n%s", cfg)
	}
}

// ---- galopin vibe login | logout | status ----

// fakeVibe is a stand-in for vibe-acp: it records how it was started and, like Vibe's setup,
// writes a key file into VIBE_HOME and edits config.toml.
func fakeVibe(t *testing.T, record string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell stand-in")
	}
	script := filepath.Join(t.TempDir(), "fake-vibe-acp")
	body := `#!/bin/sh
{
  echo "args=$*"
  echo "VIBE_HOME=$VIBE_HOME"
  echo "KEYRING_OFF=$VIBE_TEST_DISABLE_KEYRING"
  echo "STRAY=${MISTRAL_API_KEY:-unset}"
  echo "HOME=$HOME"
} > "` + record + `"
[ -n "$FAKE_VIBE_FAIL" ] && exit 3
[ -n "$FAKE_VIBE_NO_KEY" ] || { printf 'MISTRAL_API_KEY=fake\n' > "$VIBE_HOME/.env"; chmod 644 "$VIBE_HOME/.env"; }
printf 'active_model = "mistral-large-4-0"\n' >> "$VIBE_HOME/config.toml"
`
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv(vibeEnvOverride, script)
}

func enrollVibeMistral(t *testing.T) (creds string) {
	t.Helper()
	srv := fakeEnrollServer(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("VIBE_HOME", "")
	creds = filepath.Join(t.TempDir(), "credentials.json")
	if err := runEnroll(enrollArgs(srv.URL, creds, "--engine", "vibe", "--allow-free-models", "--vibe-mistral-account")); err != nil {
		t.Fatal(err)
	}
	return creds
}

func TestVibeLoginRunsVibesSetupInGalopinsHome(t *testing.T) {
	creds := enrollVibeMistral(t)
	record := filepath.Join(t.TempDir(), "rec")
	fakeVibe(t, record)
	t.Setenv("MISTRAL_API_KEY", "stray-from-the-shell")
	t.Setenv("VIBE_HOME", "/somewhere/else")
	userHome := os.Getenv("HOME")
	home := vibeHomeFor(creds)
	before, _ := os.ReadFile(filepath.Join(home, "config.toml"))

	var out, errb bytes.Buffer
	if err := vibeLogin(creds, strings.NewReader(""), &out, &errb, false); err != nil {
		t.Fatalf("login: %v\n%s", err, errb.String())
	}
	rec, _ := os.ReadFile(record)
	for _, want := range []string{"args=--setup", "VIBE_HOME=" + home, "KEYRING_OFF=1", "STRAY=unset", "HOME=" + userHome} {
		if !strings.Contains(string(rec), want) {
			t.Errorf("Vibe was started without %q:\n%s", want, rec)
		}
	}
	envPath := filepath.Join(home, vibeEnvFile)
	fi, err := os.Stat(envPath)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != 0o600 {
		t.Errorf(".env mode = %v, want 0600 (galopin tightens what Vibe left)", fi.Mode().Perm())
	}
	if _, err := os.Stat(filepath.Join(userHome, ".vibe")); err == nil {
		t.Error("the user's ~/.vibe was created")
	}
	after, _ := os.ReadFile(filepath.Join(home, "config.toml"))
	if string(after) != string(before) {
		t.Errorf("Vibe's edit of config.toml was not undone:\n%s", after)
	}
	// Nothing galopin prints carries the key.
	if s := out.String() + errb.String(); strings.Contains(s, "fake") && strings.Contains(s, "MISTRAL_API_KEY=") {
		t.Errorf("output shows the key: %s", s)
	}
	if !strings.Contains(errb.String(), "does not read it") {
		t.Errorf("output: %s", errb.String())
	}

	// status: signed in; logout removes the file only.
	var st bytes.Buffer
	if err := vibeStatus(creds, &st); err != nil || !strings.Contains(st.String(), "key file is stored") || !strings.Contains(st.String(), "on (") {
		t.Errorf("status: %v %s", err, st.String())
	}
	if err := vibeLogout(creds, &errb); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(envPath); err == nil {
		t.Error("logout left the .env")
	}
	if _, err := os.Stat(filepath.Join(home, "config.toml")); err != nil {
		t.Errorf("logout removed the config: %v", err)
	}
	if err := vibeLogout(creds, &errb); err != nil {
		t.Errorf("a second logout: %v", err)
	}
}

func TestVibeLoginRefusals(t *testing.T) {
	// not enrolled at all
	if err := vibeLogin(filepath.Join(t.TempDir(), "none.json"), strings.NewReader(""), &bytes.Buffer{}, &bytes.Buffer{}, false); err == nil {
		t.Error("login without credentials")
	}
	// a Vibe machine that did not opt in
	srv := fakeEnrollServer(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("VIBE_HOME", "")
	creds := filepath.Join(t.TempDir(), "credentials.json")
	if err := runEnroll(enrollArgs(srv.URL, creds, "--engine", "vibe")); err != nil {
		t.Fatal(err)
	}
	err := vibeLogin(creds, strings.NewReader(""), &bytes.Buffer{}, &bytes.Buffer{}, false)
	if err == nil || !strings.Contains(err.Error(), "--vibe-mistral-account") {
		t.Errorf("no opt-in: %v", err)
	}
	// opted in, but no terminal
	creds2 := enrollVibeMistral(t)
	fakeVibe(t, filepath.Join(t.TempDir(), "rec"))
	err = vibeLogin(creds2, strings.NewReader(""), &bytes.Buffer{}, &bytes.Buffer{}, true)
	if err == nil || !strings.Contains(err.Error(), "terminal") {
		t.Errorf("no terminal: %v", err)
	}
}

func TestVibeLoginFailureAndMissingKeyAreReported(t *testing.T) {
	creds := enrollVibeMistral(t)
	fakeVibe(t, filepath.Join(t.TempDir(), "rec"))
	cfg := filepath.Join(vibeHomeFor(creds), "config.toml")
	before, _ := os.ReadFile(cfg)

	t.Setenv("FAKE_VIBE_FAIL", "1")
	err := vibeLogin(creds, strings.NewReader(""), &bytes.Buffer{}, &bytes.Buffer{}, false)
	if err == nil || !strings.Contains(err.Error(), "did not finish") {
		t.Errorf("failed sign-in: %v", err)
	}
	t.Setenv("FAKE_VIBE_FAIL", "")
	t.Setenv("FAKE_VIBE_NO_KEY", "1")
	err = vibeLogin(creds, strings.NewReader(""), &bytes.Buffer{}, &bytes.Buffer{}, false)
	if err == nil || !strings.Contains(err.Error(), "without storing a key") {
		t.Errorf("no key stored: %v", err)
	}
	if after, _ := os.ReadFile(cfg); string(after) != string(before) {
		t.Errorf("config.toml left edited:\n%s", after)
	}
}
