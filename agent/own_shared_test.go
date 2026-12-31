package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"galopin/internal/filesconn"
)

// A secret written into goose's config.yaml after the connector started is kept
// out of the shared folders from then on.
func TestSharedFoldersFollowTheSecretFilesAsTheyAreNow(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, "cfg"))
	state := filepath.Join(home, "cfg", "galopin")
	config := filepath.Join(home, "cfg", "goose", "config.yaml")
	write := func(p, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(config, "mine\n")
	write(filepath.Join(state, localAgentsFileName), `{"port":1,"secret":"zz-local-secret"}`)
	if err := filesconn.Save(state, filesconn.Config{Folders: []filesconn.Folder{{Path: home}}}); err != nil {
		t.Fatal(err)
	}
	mc := &machine{policyPath: filepath.Join(state, policyFileName)}
	hub := mc.startConnectors(state, filepath.Join(state, "mcp.json"))
	defer hub.Shutdown()
	cs, err := mc.sharedFiles.Connect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	read := func() (string, bool) {
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "read_text_file", Arguments: map[string]any{"path": config}})
		if err != nil {
			t.Fatal(err)
		}
		return res.Content[0].(*mcp.TextContent).Text, res.IsError
	}
	if got, isErr := read(); isErr {
		t.Fatalf("before: %s", got)
	}
	write(config, "Authorization: Bearer zz-local-secret\n")
	if got, isErr := read(); !isErr || !strings.Contains(got, "not found") {
		t.Errorf("after: %s", got)
	}
}
