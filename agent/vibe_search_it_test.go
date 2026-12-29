package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"galopin/internal/backend"
	"galopin/internal/mockllm"
	"galopin/internal/permrules"
	"galopin/internal/policy"
)

// searchRig is a Vibe rig whose Mistral provider is a stand-in and whose Vibe home holds a
// key that is no key: Vibe offers web_search only with a Mistral credential, and nothing
// here reaches Mistral. It returns what the stand-in was asked.
func searchRig(t *testing.T, pol policy.Policy) (*vibeRig, func() []string) {
	t.Helper()
	r := newVibeRigWith(t, pol, pol.OwnProviders())
	_ = r.b.Stop()
	var mu sync.Mutex
	var asked []string
	mistral := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		raw, _ := io.ReadAll(req.Body)
		if req.Method == http.MethodPost {
			mu.Lock()
			asked = append(asked, req.URL.Path+" "+string(raw))
			mu.Unlock()
		}
		http.Error(w, `{"message":"stand-in"}`, http.StatusForbidden)
	}))
	t.Cleanup(mistral.Close)
	// the key is where the user's own Vibe keeps it on a computer with no keyring
	userVibe := filepath.Join(os.Getenv("HOME"), ".vibe")
	if err := os.MkdirAll(userVibe, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userVibe, ".env"), []byte("MISTRAL_API_KEY=not-a-key\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if pol.OwnProviders() { // the first start, with no sign-in, took them out
		if err := writeVibeEngineConfigWith(r.home, r.creds, []gatewayModel{{ID: "mock-model", ContextWindow: 32000}}, usualVibeOwn(true), pol.VibeSearchAllowed()); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(r.home, "config.toml")
	cfg, _ := os.ReadFile(path)
	text := strings.ReplaceAll(string(cfg), "https://api.mistral.ai/v1", mistral.URL+"/v1")
	if !pol.OwnProviders() {
		// Vibe has a Mistral provider of its own: point that one at the stand-in too.
		text += "\n[[providers]]\nname = \"mistral\"\napi_base = \"" + mistral.URL + "/v1\"\napi_key_env_var = \"MISTRAL_API_KEY\"\nbackend = \"mistral\"\n"
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	if !pol.OwnProviders() { // then galopin gives Vibe no way to it: a stray one in its home
		if err := os.WriteFile(filepath.Join(r.home, ".env"), []byte("MISTRAL_API_KEY=not-a-key\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	r.start()
	return r, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(asked)
	}
}

// offeredTools is the tools the last model request of one turn carried.
func offeredTools(t *testing.T, r *vibeRig) []string {
	t.Helper()
	ctx := context.Background()
	sess, err := r.b.CreateSession(ctx, r.work, backend.CreateSessionOptions{Title: "tools"})
	if err != nil {
		t.Fatal(err)
	}
	r.turn(sess.ID, "hello", backend.DecisionReject)
	resp, err := http.Get(r.mockURL + "/__control/request-log")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var log struct {
		Requests []struct {
			Tools []string `json:"tools"`
		} `json:"requests"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&log); err != nil {
		t.Fatal(err)
	}
	var tools []string
	for _, e := range log.Requests {
		if len(e.Tools) > 0 {
			tools = e.Tools
		}
	}
	if !slices.Contains(tools, "web_fetch") {
		t.Fatalf("no tool list seen: %v", tools)
	}
	return tools
}

func vibeLogsAbout(t *testing.T, r *vibeRig, word string) {
	t.Helper()
	logs, _ := filepath.Glob(filepath.Join(r.home, "logs", "*.log"))
	for _, p := range logs {
		b, _ := os.ReadFile(p)
		for _, line := range strings.Split(string(b), "\n") {
			if strings.Contains(line, word) || strings.Contains(line, "Vibe ignores") || strings.Contains(line, "has no effect") {
				t.Errorf("vibe log: %.400s", line)
			}
		}
	}
	t.Logf("checked %d vibe log file(s)", len(logs))
}

const searchQuery = "galopin test query"

func searchCall(id string) mockllm.Scenario {
	return mockllm.Scenario{
		ToolCalls:    []mockllm.ToolCall{{ID: id, Name: "web_search", Arguments: `{"query":"` + searchQuery + `"}`}},
		FinishReason: "tool_calls",
	}
}

// With Vibe's own providers kept the model is offered web_search, each call is an ask of
// the web class that shows the query, Plan refuses it and Allow runs it.
func TestVibeEngineWebSearchAsksAsWeb(t *testing.T) {
	pol := policy.Default()
	pol.AllowEngineProviders = boolPtr(true)
	r, asked := searchRig(t, pol)
	ctx := context.Background()
	tools := offeredTools(t, r)
	if !slices.Contains(tools, "web_search") {
		t.Fatalf("web_search is not offered: %v", tools)
	}
	mc, ws := vibeMachine(t, r)

	// the ask, read off the backend
	_ = r.b.Stop()
	r.start()
	sess, err := r.b.CreateSession(ctx, r.work, backend.CreateSessionOptions{Title: "ask"})
	if err != nil {
		t.Fatal(err)
	}
	r.scenario(searchCall("call_ask"))
	asks, _ := r.turn(sess.ID, "search please", backend.DecisionReject)
	if len(asks) == 0 {
		t.Fatal("web_search did not ask")
	}
	ask := asks[0]
	key, patterns := r.classify(ask)
	class, readOnly, _ := mc.askClass(r.work, ask)
	t.Logf("ask tool=%q title=%q metadata=%v -> key=%q patterns=%v class=%q", ask.Tool, ask.Title, ask.Metadata, key, patterns, class)
	if ask.Tool != "websearch" || key != "websearch" || class != "web" || readOnly {
		t.Errorf("tool=%q key=%q class=%q readOnly=%v", ask.Tool, key, class, readOnly)
	}
	if ask.Metadata["query"] != searchQuery || !slices.Equal(patterns, []string{searchQuery}) || !strings.Contains(ask.Title, searchQuery) {
		t.Errorf("the query is not on the ask: %q %v %v", ask.Title, patterns, ask.Metadata)
	}
	if got := asked(); len(got) != 0 {
		t.Errorf("a rejected search reached Mistral: %v", got)
	}

	// Plan refuses it, Allow runs it
	_ = r.b.Stop()
	r.start()
	mc, ws = vibeMachine(t, r)
	plan := sessionOf(t, vibeOp(t, mc, "session.create", map[string]any{"workspaceId": ws, "modeId": "plan"}))
	r.scenario(searchCall("call_plan"))
	before := len(mockEntries(t, r.mockURL))
	runToIdle(t, mc, plan.ID, "search on plan")
	result := ""
	for _, e := range mockEntries(t, r.mockURL)[before:] {
		if v := e.Headers["x-body-last-tool-result"]; v != "" {
			result = v
		}
	}
	t.Logf("plan: %.200s", result)
	if !strings.Contains(result, "tool_denied") || len(asked()) != 0 {
		t.Errorf("Plan did not refuse the search: %q, Mistral asked %v", result, asked())
	}

	allow := sessionOf(t, vibeOp(t, mc, "session.create", map[string]any{"workspaceId": ws}))
	if err := r.b.(backend.RuleHost).SetPermissionMode(ctx, r.work, allow.ID, permrules.Allow); err != nil {
		t.Fatal(err)
	}
	r.scenario(searchCall("call_allow"))
	runToIdle(t, mc, allow.ID, "search on allow")
	tr, err := r.b.Transcript(ctx, r.work, allow.ID)
	if err != nil {
		t.Fatal(err)
	}
	seen := false
	for _, e := range tr.Messages {
		for _, part := range e.Parts {
			if part.Type != backend.PartTool {
				continue
			}
			seen = true
			if part.Tool != "websearch" {
				t.Errorf("the transcript calls the search %q (%q)", part.Tool, part.Title)
			}
		}
	}
	if !seen {
		t.Error("no tool part in the transcript")
	}
	got := asked()
	t.Logf("allow: Mistral stand-in asked %.300v", got)
	if len(got) == 0 || !strings.Contains(got[0], "conversations") || !strings.Contains(got[0], searchQuery) {
		t.Errorf("the allowed search did not run: %v", got)
	}
	vibeLogsAbout(t, r, "web_search`")
}

// Without Vibe's own providers, or with --no-vibe-search, the tool is not offered even
// when Vibe finds a Mistral key.
func TestVibeEngineWebSearchIsNotOffered(t *testing.T) {
	without := policy.Default()
	disabled := policy.Default()
	disabled.AllowEngineProviders, disabled.NoVibeSearch = boolPtr(true), true
	for name, pol := range map[string]policy.Policy{"without own providers": without, "--no-vibe-search": disabled} {
		t.Run(name, func(t *testing.T) {
			r, asked := searchRig(t, pol)
			tools := offeredTools(t, r)
			t.Logf("offered: %v", tools)
			if slices.Contains(tools, "web_search") {
				t.Errorf("web_search is offered: %v", tools)
			}
			// a model that calls it anyway gets nowhere
			sess, err := r.b.CreateSession(context.Background(), r.work, backend.CreateSessionOptions{Title: "call"})
			if err != nil {
				t.Fatal(err)
			}
			r.scenario(searchCall("call_off"))
			asks, _ := r.turn(sess.ID, "search anyway", backend.DecisionOnce)
			if len(asks) != 0 || len(asked()) != 0 {
				t.Errorf("asks=%v mistral=%v", asks, asked())
			}
			vibeLogsAbout(t, r, "web_search`")
		})
	}
}

// Own providers but no sign-in: Vibe itself leaves the tool out.
func TestVibeEngineWebSearchNeedsASignIn(t *testing.T) {
	pol := policy.Default()
	pol.AllowEngineProviders = boolPtr(true)
	r := newVibeRigWith(t, pol, true)
	tools := offeredTools(t, r)
	t.Logf("offered: %v", tools)
	if slices.Contains(tools, "web_search") {
		t.Errorf("web_search is offered with no Mistral credential: %v", tools)
	}
}
