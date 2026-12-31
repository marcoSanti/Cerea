package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"galopin/internal/backend"
)

// A write that reaches a git directory is never the approval model's to allow,
// also when the path only gets there through a link outside the project.
func TestApprovalModelReplyNeverReachesGit(t *testing.T) {
	root := t.TempDir()
	git := filepath.Join(root, "main", ".git")
	if err := os.MkdirAll(git, 0o755); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(git, alias); err != nil {
		t.Skip("no symlinks here:", err)
	}
	model := map[string]any{"kind": "review-model", "modelId": "m"}
	for _, tc := range []struct {
		name, path string
		actor      map[string]any
		want       bool
	}{
		{name: "a link into .git", path: filepath.Join(alias, "config"), actor: model},
		{name: "written .git", path: filepath.Join(git, "config"), actor: model},
		{name: "any other outside file", path: "/srv/data/notes.txt", actor: model, want: true},
		{name: "the user through the link", path: filepath.Join(alias, "config"), want: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mc, rb, _ := classMachine(t, nil)
			ctx := context.Background()
			if err := rb.SetAuto(ctx, "/x", "s1", map[string]string{"edit": "run", "outside": "ask"}); err != nil {
				t.Fatal(err)
			}
			mc.mat.ApplyBackendEvent(ctx, backend.BackendEvent{WorkspaceDir: "/x", SessionID: "s1", Event: backend.Event{
				Kind: backend.EventPermissionAsked, Request: &backend.PermissionRequest{
					ID: "per_1", SessionID: "s1", Tool: "edit", Patterns: []string{tc.path},
				},
			}})
			if _, held := pendingClass(mc, "per_1"); !held {
				t.Fatal("no card was left to answer")
			}
			_, operr := mc.opPermissionReply(ctx, replyArgs(t, "per_1", "once", tc.actor))
			if got := operr == nil; got != tc.want {
				t.Fatalf("accepted = %v (%v), want %v", got, operr, tc.want)
			}
		})
	}
}
