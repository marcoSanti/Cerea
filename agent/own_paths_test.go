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

// The connector as `run` builds it: a shared folder that holds galopin's state
// folder, a custom mcp.json and another desktop profile gives none of them.
func TestTheBuiltInFilesConnectorKeepsGalopinsOwnOut(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(home, "app", "profiles", "one", "galopin")
	other := filepath.Join(home, "app", "profiles", "two", "galopin", "credentials.json")
	mcpPath := filepath.Join(home, "project", "mcp.json")
	creds := filepath.Join(state, "credentials.json")
	for _, p := range []string{creds, other, mcpPath} {
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("secret"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := filesconn.Save(state, filesconn.Config{Folders: []filesconn.Folder{{Path: home}}}); err != nil {
		t.Fatal(err)
	}
	mc := &machine{credsPath: creds}
	hub := mc.startConnectors(state, mcpPath)
	defer hub.Shutdown()
	cs, err := mc.sharedFiles.Connect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	for _, p := range []string{creds, other, mcpPath, filepath.Join(state, filesconn.FileName)} {
		res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "read_text_file", Arguments: map[string]any{"path": p}})
		if err != nil {
			t.Fatal(err)
		}
		if got := res.Content[0].(*mcp.TextContent).Text; !res.IsError || !strings.Contains(got, "not found") {
			t.Errorf("%s: %s", p, got)
		}
	}
}
