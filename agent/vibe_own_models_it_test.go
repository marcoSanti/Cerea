package main

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"galopin/internal/backend"
	"galopin/internal/mockllm"
	"galopin/internal/policy"
)

// The real Vibe's own code asks a stand-in for Mistral for the account's list; a running
// Vibe then takes a model that came later, without a restart.
func TestVibeEngineListsTheAccountsModels(t *testing.T) {
	pol := policy.Default()
	pol.AllowEngineProviders = boolPtr(true)
	r := newVibeRigWith(t, pol, false)
	_ = r.b.Stop()
	userVibe := filepath.Join(os.Getenv("HOME"), ".vibe")
	if err := os.MkdirAll(userVibe, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userVibe, ".env"), []byte("MISTRAL_API_KEY=not-a-key\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	const entry = `{"id":"ID","label":"LABEL","aliases":[],"max_context_length":200000,"provider":"mistral","requires":REQ,
		"parameters":{"temperature":0.5,"reasoning":["none","high"],"auto_compact_threshold":null},
		"capabilities":{"completion_chat":true,"function_calling":true,"vision":false}}`
	model := func(id, requires string) string {
		return strings.NewReplacer("ID", id, "LABEL", strings.ToUpper(id), "REQ", requires).Replace(entry)
	}
	var body atomic.Value
	body.Store(`{"models":[` + model("lab-one", "null") + `,` + model("dear-one", `{"something":"unknown"}`) + `]}`)
	var auth atomic.Value
	auth.Store("")
	mistral := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		b := body.Load().(string)
		if req.URL.Path != "/v1/model-catalog" || b == "" {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		auth.Store(req.Header.Get("Authorization"))
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, b)
	}))
	t.Cleanup(mistral.Close)
	old := vibeMistralAPIBase
	vibeMistralAPIBase = mistral.URL + "/v1"
	t.Cleanup(func() { vibeMistralAPIBase = old })

	signIn := sessionVibeSignIn(r.home)
	names := func() string {
		l := sessionVibeOwnModels(r.home, signIn)
		var ids []string
		for _, m := range l.models {
			ids = append(ids, m.Alias)
		}
		t.Log(l.note())
		if l.cached {
			ids = append(ids, "cached")
		}
		if l.err != nil && !l.last {
			return l.err.Error()
		}
		if l.last {
			ids = append(ids, "last")
		}
		return strings.Join(ids, " ")
	}
	good := body.Load().(string)
	body.Store("")
	if got := names(); got != "Mistral did not give it" {
		t.Errorf("no answer and nothing saved: %q", got)
	}
	body.Store(good)
	if got := names(); got != "own-account-lab-one" || auth.Load() != "Bearer not-a-key" {
		t.Fatalf("listed %q", got)
	}
	body.Store("")
	if got := names(); got != "own-account-lab-one cached" {
		t.Errorf("no answer: %q", got)
	}

	if err := os.Remove(filepath.Join(r.home, "model_catalog_cache.json")); err != nil {
		t.Fatal(err)
	}
	if got := names(); got != "own-account-lab-one last" {
		t.Errorf("no answer and no copy of Vibe's: %q", got)
	}

	write := func() {
		t.Helper()
		gw := []gatewayModel{{ID: "mock-model", ContextWindow: 32000}}
		if err := writeVibeEngineConfigWith(r.home, r.creds, gw, sessionVibeOwnModels(r.home, signIn), true); err != nil {
			t.Fatal(err)
		}
	}
	body.Store(good)
	write()
	r.start()
	ctx := context.Background()
	pick := func(id string) {
		t.Helper()
		sess, err := r.b.CreateSession(ctx, r.work, backend.CreateSessionOptions{Title: id})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := r.b.SetModel(ctx, r.work, sess.ID, id); err != nil {
			t.Errorf("%s: %v", id, err)
		}
	}
	pick("own-account-lab-one")
	body.Store(`{"models":[` + model("lab-one", "null") + `,` + model("lab-two", "null") + `]}`)
	write()
	pick("own-account-lab-two")
	found := ""
	models, _ := r.b.Models(ctx, r.work)
	for _, m := range models {
		found += m.ID + "|" + m.Label + " "
	}
	if !strings.Contains(found, "own-account-lab-two|LAB-TWO (your Mistral account)") {
		t.Errorf("models = %s", found)
	}
}

// A provider of the user's own Vibe config works in a session, as opencode's own do: its key
// is found where the user's Vibe keeps it and never reaches a command.
func TestVibeEngineUsesTheUsersOwnProviders(t *testing.T) {
	pol := policy.Default()
	pol.AllowEngineProviders = boolPtr(true)
	r := newVibeRigWith(t, pol, false)
	_ = r.b.Stop()
	lab := httptest.NewServer(mockllm.New())
	t.Cleanup(lab.Close)
	userVibe := filepath.Join(os.Getenv("HOME"), ".vibe")
	if err := os.MkdirAll(userVibe, 0o700); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{
		".env": "MYLAB_KEY=lab-secret-1\n",
		"config.toml": `active_model = "big"
[[providers]]
name = "mylab"
api_base = "` + lab.URL + `/v1"
api_key_env_var = "MYLAB_KEY"
[providers.extra_headers]
X-Lab = "yes"
[[providers]]
name = "nokey"
api_base = "http://127.0.0.1:1/v1"
api_key_env_var = "OTHER_KEY"
[[models]]
name = "lab-big-1"
provider = "mylab"
alias = "big"
max_context_length = 100000
thinking = "medium"
thinking_levels = ["low", "medium", "high"]
[[models]]
name = "x"
provider = "nokey"
alias = "x"
[[models]]
name = "mistral-old"
provider = "mistral"
alias = "old"
`} {
		if err := os.WriteFile(filepath.Join(userVibe, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	own := sessionVibeOwnModels(r.home, sessionVibeSignIn(r.home))
	notes := strings.Join(own.notes(), "\n")
	t.Log(notes)
	if !own.has("mylab/big") || len(own.user) != 1 || own.mistral {
		t.Fatalf("own = %+v", own)
	}
	if !strings.Contains(notes, "nokey: the key named in") || strings.Contains(notes, "lab-secret") {
		t.Errorf("notes = %s", notes)
	}
	// what one bad entry or file does to the rest
	conf := filepath.Join(userVibe, "config.toml")
	good, _ := os.ReadFile(conf)
	odd := string(good) + `[[providers]]
name = "pasted"
api_base = "http://127.0.0.1:1/v1"
api_key_env_var = "gsk_pasted"
[[models]]
name = "p"
provider = "pasted"
alias = "p"
[[models]]
name = "n"
provider = 7
alias = "n"
[[models]]
name = "nested"
provider = "mylab"
alias = "nested"
[models.foo]
provider = "galopin"
`
	if err := os.WriteFile(conf, []byte(odd), 0o600); err != nil {
		t.Fatal(err)
	}
	bad := filepath.Join(userVibe, "config.d", "bad.toml")
	if err := os.MkdirAll(filepath.Dir(bad), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bad, []byte("not toml"), 0o600); err != nil {
		t.Fatal(err)
	}
	odds := sessionVibeOwnModels(r.home, vibeSignIn{files: true})
	if n := strings.Join(odds.notes(), "\n"); !odds.has("mylab/big") || !odds.has("mylab/nested") || len(odds.user) != 2 || strings.Contains(n, "gsk_pasted") || !strings.Contains(n, "pasted: the key named in") || !strings.Contains(n, "bad.toml, which could not be read") {
		t.Errorf("odd config: %+v\n%s", odds.user, n)
	}
	if strings.Contains(odds.user[1].TOML, "foo") {
		t.Errorf("an unknown table was copied:\n%s", odds.user[1].TOML)
	}
	_ = os.Remove(bad)
	if err := os.WriteFile(conf, good, 0o600); err != nil {
		t.Fatal(err)
	}
	// a session that is already open takes the model too
	r.start()
	ctx := context.Background()
	sess, err := r.b.CreateSession(ctx, r.work, backend.CreateSessionOptions{Title: "own"})
	if err != nil {
		t.Fatal(err)
	}
	if err := writeVibeEngineConfigWith(r.home, r.creds, []gatewayModel{{ID: "mock-model", ContextWindow: 32000}}, own, false); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(r.home, "config.toml")); strings.Contains(string(b), "lab-secret") {
		t.Error("the key is in galopin's config")
	}
	models, _ := r.b.Models(ctx, r.work)
	var listed backend.Model
	for _, m := range models {
		if m.ID == "mylab/big" {
			listed = m
		}
	}
	if listed.Label != "big (your mylab provider)" || listed.ProviderID != "" || listed.Images || strings.Join(listed.Efforts, " ") != "low medium high" {
		t.Fatalf("listed = %+v of %+v", listed, models)
	}
	if _, err := r.b.SetModel(ctx, r.work, sess.ID, "mylab/big"); err != nil {
		t.Fatal(err)
	}
	r.mockURL = lab.URL
	r.scenario(mockllm.Scenario{ToolCalls: []mockllm.ToolCall{{ID: "env1", Name: "bash", Arguments: `{"command":"env > env.txt"}`}}, FinishReason: "tool_calls",
		Routes: []mockllm.Route{{Contains: "env1", Scenario: mockllm.Scenario{Content: []string{"done"}, FinishReason: "stop"}}}})
	r.turn(sess.ID, "print it", backend.DecisionOnce)
	entries := mockEntries(t, lab.URL)
	if len(entries) == 0 {
		tr, _ := r.b.Transcript(ctx, r.work, sess.ID)
		t.Fatalf("the provider was not asked: %+v", tr.Messages[len(tr.Messages)-1].Message)
	}
	if h := entries[0].Headers; h["authorization"] != "Bearer lab-secret-1" || h["x-lab"] != "yes" {
		t.Errorf("the provider's key or header did not arrive (%d headers)", len(h))
	}
	out, _ := os.ReadFile(filepath.Join(r.work, "env.txt"))
	if !strings.Contains(string(out), "PATH=") || strings.Contains(string(out), "lab-secret") || strings.Contains(string(out), "MYLAB") {
		t.Error("the command's environment is missing or holds the key")
	}
	tr, _ := r.b.Transcript(ctx, r.work, sess.ID)
	if n := len(tr.Messages); n != 2 || strings.Contains(fmt.Sprintf("%+v", tr.Messages), "reload") {
		t.Errorf("the reload is in the transcript (%d messages)", n)
	}
	// the level goes back to the model's own start
	es := r.b.(backend.EffortSetter)
	for _, level := range []string{"high", ""} {
		if _, err := es.SetEffort(ctx, r.work, sess.ID, level); err != nil {
			t.Fatalf("effort %q: %v", level, err)
		}
		want := level
		if want == "" {
			want = "medium"
		}
		r.scenario(mockllm.Scenario{Content: []string{"ok"}, FinishReason: "stop"})
		r.turn(sess.ID, "think "+level, backend.DecisionOnce)
		entries := mockEntries(t, lab.URL)
		if got := entries[len(entries)-1].Headers["x-body-reasoning-effort"]; got != want {
			t.Errorf("effort %q reached the provider as %q", level, got)
		}
	}
}
