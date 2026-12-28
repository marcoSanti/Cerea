//go:build unix

package acp

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// startGroup runs a script as an agent is run and returns once it has written "ready".
func startGroup(t *testing.T, script string) (cmd *exec.Cmd, exited chan struct{}, dir string) {
	t.Helper()
	dir = t.TempDir()
	cmd = exec.Command("sh", "-c", script)
	cmd.Dir = dir
	setProcAttrs(cmd)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { signalGroupKill(cmd) })
	exited = make(chan struct{})
	go func() { _ = cmd.Wait(); close(exited) }()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(dir, "ready")); err == nil {
			return cmd, exited, dir
		}
		if time.Now().After(deadline) {
			t.Fatal("the script never started")
		}
	}
}

func TestStopWaitsForAWorkerThatOutlivesTheAgent(t *testing.T) {
	// The worker ignores SIGTERM and writes once more before it ends, as Vibe's does.
	cmd, exited, dir := startGroup(t, `(trap "" TERM; : > ready; sleep 0.5; : > last) & trap "exit 0" TERM; while :; do sleep 0.05; done`)
	stopGroup(cmd, exited, 10*time.Second)
	if _, err := os.Stat(filepath.Join(dir, "last")); err != nil {
		t.Fatalf("stop returned before the worker's last write: %v", err)
	}
}

func TestStopKillsAWorkerThatDoesNotEnd(t *testing.T) {
	cmd, exited, _ := startGroup(t, `(trap "" TERM; : > ready; while :; do sleep 0.05; done) & trap "exit 0" TERM; while :; do sleep 0.05; done`)
	start := time.Now()
	stopGroup(cmd, exited, 300*time.Millisecond)
	if d := time.Since(start); d > 5*time.Second {
		t.Fatalf("stop took %s", d)
	}
}
