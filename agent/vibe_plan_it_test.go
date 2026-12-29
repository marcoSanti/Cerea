package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"galopin/internal/backend"
	"galopin/internal/mockllm"
	"galopin/internal/policy"
)

// vibeMachine is a machine over the rig's Vibe, consuming its events as run does.
func vibeMachine(t *testing.T, r *vibeRig) (*machine, string) {
	t.Helper()
	mc := newTestMachine(t, r.b)
	w, err := mc.workspaces.Create("ws", r.work, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if err := mc.mat.Start(ctx); err != nil {
		t.Fatal(err)
	}
	return mc, w.ID
}

func vibeOp(t *testing.T, mc *machine, op string, args map[string]any) any {
	t.Helper()
	raw, _ := json.Marshal(args)
	res, oe := mc.Handle(context.Background(), op, raw)
	if oe != nil {
		t.Fatalf("%s: %v", op, oe)
	}
	return res
}

// runToIdle prompts and waits for the turn to end.
func runToIdle(t *testing.T, mc *machine, id, text string) {
	t.Helper()
	vibeOp(t, mc, "session.prompt", map[string]any{"sessionId": id, "text": text})
	deadline := time.After(2 * time.Minute)
	busy := false
	for {
		st, _ := mc.mat.Status(id)
		if st == backend.StatusBusy {
			busy = true
		} else if busy {
			return
		}
		select {
		case <-deadline:
			t.Fatal("turn timed out")
		case <-time.After(20 * time.Millisecond):
		}
	}
}

// planRefuses runs a command and an edit in the session: neither may happen.
func planRefuses(t *testing.T, r *vibeRig, mc *machine, id, when string) {
	t.Helper()
	for name, call := range map[string]mockllm.ToolCall{
		"ran.txt":    {ID: "call_cmd_" + when, Name: "bash", Arguments: `{"command":"echo hi > ran.txt"}`},
		"edited.txt": {ID: "call_edit_" + when, Name: "write_file", Arguments: `{"path":"edited.txt","content":"x"}`},
	} {
		r.scenario(mockllm.Scenario{ToolCalls: []mockllm.ToolCall{call}, Content: []string{"done"}, FinishReason: "tool_calls", ChunkDelayMs: 200})
		before := len(mockEntries(t, r.mockURL))
		runToIdle(t, mc, id, "do "+name+" "+when)
		// the turn's last request carries this call's own result
		result := ""
		for _, e := range mockEntries(t, r.mockURL)[before:] {
			if v := e.Headers["x-body-last-tool-result"]; v != "" {
				result = v
			}
		}
		t.Logf("%s %s: %.200s", when, name, result)
		if !strings.Contains(result, "tool_denied") {
			t.Errorf("%s: %s was not put to galopin and refused", when, name)
		}
		if _, err := os.Stat(filepath.Join(r.work, name)); err == nil {
			t.Errorf("%s: %s was written on Plan", when, name)
		}
	}
}

func TestVibeEnginePlanRefusesEditsAndCommands(t *testing.T) {
	r := newVibeRig(t)
	mc, ws := vibeMachine(t, r)
	s := sessionOf(t, vibeOp(t, mc, "session.create", map[string]any{"workspaceId": ws, "modeId": "plan"}))
	if s.PermissionMode != "deny" || s.ModeID != vibeModeAsk {
		t.Fatalf("created on %q, mode %q", s.PermissionMode, s.ModeID)
	}
	planRefuses(t, r, mc, s.ID, "new")

	// after a restart of galopin the session is still on Plan
	_ = r.b.Stop()
	r.start()
	mc, ws = vibeMachine(t, r)
	vibeOp(t, mc, "session.list", map[string]any{"workspaceId": ws})
	got := sessionOf(t, vibeOp(t, mc, "session.get", map[string]any{"sessionId": s.ID}))
	if got.PermissionMode != "deny" {
		t.Fatalf("after a restart: %q", got.PermissionMode)
	}
	planRefuses(t, r, mc, s.ID, "restarted")

	for word, want := range map[string]string{"build": "ask"} {
		got = sessionOf(t, vibeOp(t, mc, "session.setMode", map[string]any{"sessionId": s.ID, "modeId": word}))
		if got.PermissionMode != want || got.ModeID != vibeModeAsk {
			t.Errorf("%s: %q, mode %q", word, got.PermissionMode, got.ModeID)
		}
	}
	got = sessionOf(t, vibeOp(t, mc, "session.setMode", map[string]any{"sessionId": s.ID, "modeId": "plan"}))
	if got.PermissionMode != "deny" || got.ModeID != vibeModeAsk {
		t.Errorf("plan: %q, mode %q", got.PermissionMode, got.ModeID)
	}
}

func TestVibeEngineAFailedTurnStays(t *testing.T) {
	r := newVibeRig(t)
	ctx := context.Background()
	sess, err := r.b.CreateSession(ctx, r.work, backend.CreateSessionOptions{Title: "fail"})
	if err != nil {
		t.Fatal(err)
	}
	r.scenario(mockllm.Scenario{Status: 400, Body: `{"error":{"message":"the mock refuses this"}}`})
	r.turn(sess.ID, "fail please", backend.DecisionOnce)
	tr, err := r.b.Transcript(ctx, r.work, sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	last := tr.Messages[len(tr.Messages)-1].Message
	if tr.Status != backend.StatusError || last.Role != "assistant" || last.Error == "" {
		t.Fatalf("status %s, last %+v", tr.Status, last)
	}
	t.Logf("kept: %s", last.Error)
	r.scenario(mockllm.Scenario{Content: []string{"fine"}, FinishReason: "stop"})
	r.turn(sess.ID, "again", backend.DecisionOnce)
	tr, _ = r.b.Transcript(ctx, r.work, sess.ID)
	if last = tr.Messages[len(tr.Messages)-1].Message; tr.Status != backend.StatusIdle || last.Error != "" {
		t.Errorf("after a good turn: status %s, last %+v", tr.Status, last)
	}
}

// A gateway model and the user's own with one name each reach their own provider under
// that name, and Mistral's refusal (403) says what it most likely means.
func TestVibeEngineOwnAndGatewayModelsOfOneName(t *testing.T) {
	pol := policy.Default()
	pol.AllowFreeModels, pol.AllowEngineProviders = true, boolPtr(true)
	r := newVibeRigWith(t, pol, true)
	_ = r.b.Stop()
	var mu sync.Mutex
	var asked, bearers []string
	mistral := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		var body struct {
			Model string `json:"model"`
		}
		raw, _ := io.ReadAll(req.Body)
		if req.Method == http.MethodPost && json.Unmarshal(raw, &body) == nil {
			mu.Lock()
			asked, bearers = append(asked, body.Model), append(bearers, req.Header.Get("Authorization"))
			mu.Unlock()
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = io.WriteString(w, `{"object":"error","message":"Your tier does not include this model.","type":"forbidden"}`)
	}))
	t.Cleanup(mistral.Close)

	creds := &credentials{}
	raw, _ := os.ReadFile(r.credsPath)
	if err := json.Unmarshal(raw, creds); err != nil {
		t.Fatal(err)
	}
	gw := []gatewayModel{
		{ID: "mistral-5-flash", ContextWindow: 40000},
		{ID: "mistral-large-4-0", ContextWindow: 40000},
	}
	if err := writeVibeEngineConfigWith(r.home, creds, gw, usualVibeOwn(true), true); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(r.home, "config.toml")
	cfg, _ := os.ReadFile(path)
	cfg = []byte(strings.Replace(string(cfg), "https://api.mistral.ai/v1", mistral.URL+"/v1", 1))
	if err := os.WriteFile(path, cfg, 0o600); err != nil {
		t.Fatal(err)
	}
	// A key that is no key, so that Vibe calls the stand-in. The rig's computer has no keyring:
	// the key is where the user's own Vibe keeps it there, and galopin's Vibe finds it.
	userVibe := filepath.Join(os.Getenv("HOME"), ".vibe")
	if err := os.MkdirAll(userVibe, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(userVibe, ".env"), []byte("MISTRAL_API_KEY=not-a-key\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if s := sessionVibeSignIn(r.home); !s.ok || !s.files {
		t.Fatalf("sign-in = %+v", s)
	}
	r.start()
	ctx := context.Background()
	sess, err := r.b.CreateSession(ctx, r.work, backend.CreateSessionOptions{Title: "both"})
	if err != nil {
		t.Fatal(err)
	}
	models, _ := r.b.Models(ctx, r.work)
	seen := map[string]string{}
	for _, m := range models {
		seen[m.ID] = m.ProviderID
	}
	for _, name := range []string{"mistral-5-flash", "mistral-large-4-0"} {
		own := vibeOwnAliasPrefix + name
		if seen[name] != policy.GatewayProviderID || seen[own] != "" {
			t.Fatalf("models = %v", seen)
		}
		for _, id := range []string{name, own} {
			if _, err := r.b.SetModel(ctx, r.work, sess.ID, id); err != nil {
				t.Fatalf("SetModel(%s): %v", id, err)
			}
			r.scenario(mockllm.Scenario{Content: []string{"ok"}, FinishReason: "stop"})
			r.turn(sess.ID, "hello "+id, backend.DecisionOnce)
			tr, _ := r.b.Transcript(ctx, r.work, sess.ID)
			got := tr.Messages[len(tr.Messages)-1].Message.Error
			if id == name {
				found := false
				for _, q := range r.requestLog() {
					found = found || strings.Contains(strings.Join(q.Prompts, " "), "hello "+id) && q.Model == name
				}
				if !found || got != "" {
					t.Errorf("%s: gateway did not get it (error %q)", id, got)
				}
				continue
			}
			mu.Lock()
			wire := asked[len(asked)-1]
			mu.Unlock()
			if wire != name {
				t.Errorf("%s reached Mistral as %q", id, wire)
			}
			if bearers[len(bearers)-1] != "Bearer not-a-key" {
				t.Errorf("%s reached Mistral without the key kept in ~/.vibe", id)
			}
			if !strings.Contains(got, "Your tier does not include this model.") || !strings.Contains(got, "may not include this model") {
				t.Errorf("%s: error %q", id, got)
			}
		}
	}
	// Vibe hands its environment to every command: the key is not in it.
	if _, err := r.b.SetModel(ctx, r.work, sess.ID, "mistral-5-flash"); err != nil {
		t.Fatal(err)
	}
	r.scenario(mockllm.Scenario{ToolCalls: []mockllm.ToolCall{{ID: "env1", Name: "bash", Arguments: `{"command":"env > env.txt"}`}}, FinishReason: "tool_calls",
		Routes: []mockllm.Route{{Contains: "env1", Scenario: mockllm.Scenario{Content: []string{"done"}, FinishReason: "stop"}}}})
	r.turn(sess.ID, "print it", backend.DecisionOnce)
	out, _ := os.ReadFile(filepath.Join(r.work, "env.txt"))
	if !strings.Contains(string(out), "\nPATH=") {
		t.Error("no environment recorded")
	}
	for _, leak := range []string{"not-a-key", vibeMistralKeyVar, "PYTHON_KEYRING_BACKEND", "PYTHONPATH"} {
		// not the whole environment: a developer's own secrets are in it
		if strings.Contains(string(out), leak) {
			t.Errorf("%s is in a command's environment", leak)
		}
	}
}
