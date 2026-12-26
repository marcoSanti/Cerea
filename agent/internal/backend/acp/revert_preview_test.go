package acp

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"galopin/internal/backend"
)

// The preview names what a rewind would restore, relative to a symlinked workspace too,
// refuses what Revert refuses, and changes nothing.
func TestRevertPreviewListsTheFilesAndChangesNothing(t *testing.T) {
	root := t.TempDir()
	link := filepath.Join(t.TempDir(), "ws")
	if err := os.Symlink(root, link); err != nil {
		t.Skip("no symlinks")
	}
	b, fa := newTestBackendCfg(t, false, func(c *Config) { c.Rewind = true })
	var paths []any
	toCalls := 0
	fa.hook = func(fa *fakeAgent, id json.RawMessage, method string, p map[string]any) bool {
		switch method {
		case "_rewind/preview":
			fa.respond(id, map[string]any{"paths": paths})
			return true
		case "_rewind/to":
			toCalls++
		}
		return false
	}
	if !b.Capabilities().RevertPreview {
		t.Fatal("no revertPreview capability")
	}
	ctx := context.Background()
	sess, _ := b.CreateSession(ctx, link, backend.CreateSessionOptions{})
	events, _ := b.Subscribe(ctx)
	runTurnIn(t, b, fa, events, link, sess.ID, "one", "e1")
	user := userIDsIn(t, b, link, sess.ID)[0]

	paths = []any{filepath.Join(root, "sub", "b.txt"), filepath.Join(link, "a.txt"), "a.txt"}
	got, err := b.RevertPreview(ctx, link, sess.ID, user)
	if err != nil || !slices.Equal(got, []string{"a.txt", "sub/b.txt"}) {
		t.Fatalf("preview = %v %v", got, err)
	}
	paths = nil
	if got, err = b.RevertPreview(ctx, link, sess.ID, user); err != nil || got == nil || len(got) != 0 {
		t.Fatalf("an empty preview = %#v %v", got, err)
	}
	paths = []any{"/etc/passwd"}
	if _, err := b.RevertPreview(ctx, link, sess.ID, user); err == nil {
		t.Fatal("a path outside the workspace was listed")
	}
	if len(userIDsIn(t, b, link, sess.ID)) != 1 || toCalls != 0 {
		t.Fatalf("the preview changed something (rewind/to called %d times)", toCalls)
	}
	// the reservation was given back, refusals included, and is respected
	st, _ := b.reg.get(sess.ID)
	st.mu.Lock()
	held := st.rewinding
	st.busy = true
	st.mu.Unlock()
	if held {
		t.Fatal("the session is still reserved")
	}
	if _, err := b.RevertPreview(ctx, link, sess.ID, user); !errors.Is(err, backend.ErrSessionBusy) {
		t.Fatalf("mid-turn = %v", err)
	}
}
