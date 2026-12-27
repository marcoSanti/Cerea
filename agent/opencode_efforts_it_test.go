package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"galopin/internal/backend"
	backendopencode "galopin/internal/backend/opencode"
	"galopin/internal/policy"
	"galopin/internal/sessions"
)

// A model declaring its levels offers exactly those through a real opencode, the
// chosen one reaches the wire as reasoning_effort, and a session holding a level
// the model no longer offers works on the model's default. Gated like the other
// real-opencode ITs (GALOPIN_OPENCODE_IT=1).
func TestOpencodeEffortsIT(t *testing.T) {
	if !itEnabled("GALOPIN_OPENCODE_IT", "PYSTINO_AGENT_OPENCODE_IT") {
		t.Skip("set GALOPIN_OPENCODE_IT=1 to run (spawns real opencode + a mock LLM)")
	}
	if _, err := exec.LookPath("opencode"); err != nil {
		t.Skipf("opencode not on PATH: %v", err)
	}
	mockOrigin := startMockLLM(t)
	setMockScenario(t, mockOrigin, "plainText")

	root := t.TempDir()
	for _, d := range []string{"home", "config", "data", "cache", "work"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	workDir := filepath.Join(root, "work")
	conf := buildOpencodeConfig(strings.TrimPrefix(mockOrigin, "http://"), "test-secret", []gatewayModel{{
		ID: "mock-model", SupportedFeatures: []string{"reasoning"}, ReasoningEfforts: []string{"low", "high", "max"},
	}}, false, false)
	body, err := json.Marshal(conf)
	if err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(root, "opencode.json")
	if err := os.WriteFile(configPath, body, 0o644); err != nil {
		t.Fatal(err)
	}
	ocBackend := backendopencode.New(backendopencode.Config{
		ConfigPath: configPath,
		StateDir:   filepath.Join(root, "state"),
		Env: []string{
			"HOME=" + filepath.Join(root, "home"), "XDG_CONFIG_HOME=" + filepath.Join(root, "config"),
			"XDG_DATA_HOME=" + filepath.Join(root, "data"), "XDG_CACHE_HOME=" + filepath.Join(root, "cache"),
			"TMPDIR=" + itTmpDir(t), "PATH=" + os.Getenv("PATH"),
		},
		TmpDir:         filepath.Join(itTmpDir(t), "opencode-tmp"),
		StartupTimeout: 90 * time.Second,
		Logf:           t.Logf,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	if err := ocBackend.Start(ctx); err != nil {
		t.Fatalf("starting opencode: %v", err)
	}
	t.Cleanup(func() { _ = ocBackend.Stop() })
	mat := sessions.New(ocBackend, policy.Default())
	if err := mat.Start(ctx); err != nil {
		t.Fatalf("subscribing to opencode: %v", err)
	}

	models, err := ocBackend.Models(ctx, workDir)
	if err != nil {
		t.Fatal(err)
	}
	var offered []string
	for _, m := range models {
		if m.ID == "pystino/mock-model" {
			offered = m.Efforts
		}
	}
	if !slices.Equal(offered, []string{"low", "high", "max"}) {
		t.Fatalf("offered %v, want low, high, max", offered)
	}

	sess, err := ocBackend.CreateSession(ctx, workDir, backend.CreateSessionOptions{Title: "effort"})
	if err != nil {
		t.Fatal(err)
	}
	mat.Track(workDir, sess)
	// turn prompts with a probe and returns the reasoning_effort its request carried.
	turn := func(probe string) string {
		if err := ocBackend.Prompt(ctx, workDir, sess.ID, backend.Prompt{Text: probe}); err != nil {
			t.Fatalf("%s: prompt: %v", probe, err)
		}
		for _, ev := range drainEvents(t, mat, sess.ID, 60*time.Second, isIdle) {
			if ev.Kind == backend.EventError {
				t.Fatalf("%s: %s", probe, ev.ErrorMessage)
			}
		}
		resp, err := http.Get(mockOrigin + "/__control/request-headers")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out struct {
			Requests []struct {
				Prompts []string          `json:"prompts"`
				Headers map[string]string `json:"headers"`
			} `json:"requests"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		for i := len(out.Requests) - 1; i >= 0; i-- {
			if slices.Contains(out.Requests[i].Prompts, probe) {
				return out.Requests[i].Headers["x-body-reasoning-effort"]
			}
		}
		t.Fatalf("no request of %s", probe)
		return ""
	}
	set := func(effort string) {
		if _, err := ocBackend.SetEffort(ctx, workDir, sess.ID, effort); err != nil {
			t.Fatal(err)
		}
	}
	set("max")
	if got := turn("effort-probe max"); got != "max" {
		t.Fatalf("reasoning_effort = %q, want max", got)
	}
	// what a session saved before its model stopped offering "medium" holds
	set("medium")
	if got := turn("effort-probe stale"); got != "" {
		t.Fatalf("an unoffered level sent reasoning_effort %q, want the default", got)
	}
}
