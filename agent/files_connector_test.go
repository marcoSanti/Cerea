package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"galopin/internal/filesconn"
	"galopin/internal/mcpconn"
	"galopin/internal/policy"
)

func decodeRows(t *testing.T, out string) []filesFolderRow {
	t.Helper()
	var got struct {
		Folders []filesFolderRow `json:"folders"`
	}
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("not one JSON object: %q: %v", out, err)
	}
	if got.Folders == nil {
		t.Fatalf("folders must be an array, never null: %q", out)
	}
	return got.Folders
}

func TestFilesCLI(t *testing.T) {
	dir := t.TempDir()
	share := t.TempDir()
	run := func(args ...string) (string, error) {
		return captureStdout(t, func() error { return runFiles(args) })
	}
	out, err := run("list", "--json", "--state-dir", dir)
	if err != nil || strings.TrimSpace(out) != `{"folders":[]}` {
		t.Fatalf("empty list --json = %q, %v", out, err)
	}
	if _, err := run("add", share, "--state-dir", dir); err != nil {
		t.Fatal(err)
	}
	// --creds may come right after the command name (the desktop app's withCreds).
	creds := filepath.Join(dir, "credentials.json")
	out, err = run("--creds", creds, "list", "--json")
	rows := decodeRows(t, out)
	if err != nil || len(rows) != 1 || rows[0] != (filesFolderRow{Path: share, Write: false, Missing: false, Kind: "folder"}) {
		t.Fatalf("list --json = %q, %v", out, err)
	}
	if _, err := run("set", share, "--write", "--creds", creds); err != nil {
		t.Fatal(err)
	}
	rows = decodeRows(t, mustOut(t, run, "list", "--json", "--creds", creds))
	if !rows[0].Write {
		t.Errorf("set --write: %+v", rows)
	}
	if _, err := run("set", share, "--no-write", "--creds", creds); err != nil {
		t.Fatal(err)
	}
	if _, err := run("add", share, "--creds", creds); err != nil { // already shared: no downgrade, no error
		t.Fatal(err)
	}
	if _, err := run("add", share, "--write", "--creds", creds); err != nil {
		t.Fatal(err)
	}
	rows = decodeRows(t, mustOut(t, run, "list", "--json", "--creds", creds))
	if len(rows) != 1 || !rows[0].Write {
		t.Errorf("rows = %+v", rows)
	}
	if st, err := os.Stat(filepath.Join(dir, filesconn.FileName)); err != nil || st.Mode().Perm() != 0o600 {
		t.Errorf("files.json = %v, %v", st, err)
	}
	// Errors: not a folder, not shared, bad flags.
	f := filepath.Join(share, "f.txt")
	_ = os.WriteFile(f, nil, 0o600)
	for _, args := range [][]string{
		{"add", f}, {"add", filepath.Join(share, "nope")}, {"remove", t.TempDir()}, {"set", share},
		{"set", share, "--write", "--no-write"}, {"set", t.TempDir(), "--write"}, {"bogus"}, {"add"},
	} {
		if _, err := run(append(args, "--creds", creds)...); err == nil {
			t.Errorf("files %v should fail", args)
		}
	}
	// A missing folder is reported, not dropped; remove works on a gone path.
	gone := filepath.Join(t.TempDir(), "usb")
	if err := os.Mkdir(gone, 0o755); err != nil {
		t.Fatal(err)
	}
	mustOut(t, run, "add", gone, "--creds", creds)
	_ = os.Remove(gone)
	rows = decodeRows(t, mustOut(t, run, "list", "--json", "--creds", creds))
	if len(rows) != 2 || !rows[1].Missing {
		t.Errorf("rows = %+v", rows)
	}
	mustOut(t, run, "remove", gone, "--creds", creds)
	mustOut(t, run, "remove", share, "--creds", creds)
	if out := mustOut(t, run, "list", "--creds", creds); !strings.Contains(out, "no folders are shared") {
		t.Errorf("text list = %q", out)
	}
}

func mustOut(t *testing.T, run func(...string) (string, error), args ...string) string {
	t.Helper()
	out, err := run(args...)
	if err != nil {
		t.Fatalf("files %v: %v", args, err)
	}
	return out
}

func TestFilesListShowsWorkspacesReadOnly(t *testing.T) {
	dir := t.TempDir()
	ws := t.TempDir()
	reg := fmt.Sprintf(`[{"id":"w1","name":"proj","path":%q,"createdAt":"2026-01-01T00:00:00Z","archived":false},
	{"id":"w2","name":"old","path":%q,"createdAt":"2026-01-02T00:00:00Z","archived":true}]`, ws, filepath.Join(dir, "archived"))
	if err := os.WriteFile(filepath.Join(dir, "workspaces.json"), []byte(reg), 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := captureStdout(t, func() error { return runFiles([]string{"list", "--json", "--state-dir", dir}) })
	rows := decodeRows(t, out)
	if err != nil || len(rows) != 1 || rows[0] != (filesFolderRow{Path: ws, Write: false, Kind: "workspace"}) {
		t.Errorf("rows = %+v (%q), %v", rows, out, err)
	}
}

func TestFilesNameIsReserved(t *testing.T) {
	if filesconn.Name != "cerea-files" || len(mcpconn.ReservedNames) != 1 || mcpconn.ReservedNames[0] != filesconn.Name {
		t.Fatalf("the reserved name and the connector's name differ: %v %v", mcpconn.ReservedNames, filesconn.Name)
	}
}

func filesRig(t *testing.T, mcpJSON string, folders ...filesconn.Folder) *connectorsRig {
	t.Helper()
	return newConnectorsRigWith(t, 0, mcpJSON, func(dir string) {
		if len(folders) > 0 {
			if err := filesconn.Save(dir, filesconn.Config{Folders: folders}); err != nil {
				t.Fatal(err)
			}
		}
	})
}

func serverNamed(servers []any, name string) map[string]any {
	for _, s := range servers {
		if m := s.(map[string]any); m["name"] == name {
			return m
		}
	}
	return nil
}

// cerea-files appears in mcp.list beside mcp.json's servers on a connectors-only machine, opens
// over a channel and serves files; the machine answers nothing but mcp.* otherwise.
func TestCereaFilesOverAChannelOnAConnectorsMachine(t *testing.T) {
	share := t.TempDir()
	share, _ = filepath.EvalSymlinks(share)
	_ = os.WriteFile(filepath.Join(share, "hello.txt"), []byte("hello from the folder\n"), 0o644)
	_ = os.WriteFile(filepath.Join(share, ".secret"), []byte("hidden"), 0o644)
	r := filesRig(t, connectorsConfig(t), filesconn.Folder{Path: share, Write: true})

	servers := r.sc.req("l", "mcp.list", map[string]any{})["result"].(map[string]any)["servers"].([]any)
	cf := serverNamed(servers, "cerea-files")
	if cf == nil || cf["state"] != "ready" || cf["transport"] != "stdio" || cf["description"] == nil {
		t.Fatalf("cerea-files in mcp.list = %v (all: %v)", cf, servers)
	}
	if serverNamed(servers, "notes") == nil || len(servers) != 4 {
		t.Errorf("mcp.json servers are listed beside it: %v", servers)
	}
	if res := r.sc.req("u", "files.list", map[string]any{}); res["ok"] != false {
		t.Errorf("a connectors machine answers only mcp.*: %v", res)
	}

	ch := r.open("cerea-files")
	init := r.rpc(ch, 1, "initialize", `{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}`)
	if _, ok := init["result"]; !ok {
		t.Fatalf("initialize: %v", init)
	}
	r.sc.send(map[string]any{"type": "mcp", "channelId": ch, "message": map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"}})
	list := r.rpc(ch, 2, "tools/list", `{}`)
	n := len(list["result"].(map[string]any)["tools"].([]any))
	if n != len(filesconn.Tools()) {
		t.Errorf("tools/list has %d tools, want %d", n, len(filesconn.Tools()))
	}
	call := func(id int, tool string, args map[string]any) map[string]any {
		b, _ := json.Marshal(map[string]any{"name": tool, "arguments": args})
		return r.rpc(ch, id, "tools/call", string(b))
	}
	got := fmt.Sprint(call(3, "read_text_file", map[string]any{"path": filepath.Join(share, "hello.txt")})["result"])
	if !strings.Contains(got, "hello from the folder") {
		t.Errorf("read_text_file = %v", got)
	}
	got = fmt.Sprint(call(4, "list_directory", map[string]any{"path": share})["result"])
	if !strings.Contains(got, "hello.txt") || strings.Contains(got, ".secret") {
		t.Errorf("list_directory = %v", got)
	}
	got = fmt.Sprint(call(5, "write_file", map[string]any{"path": filepath.Join(share, "new.txt"), "content": "made by the chat"})["result"])
	if b, err := os.ReadFile(filepath.Join(share, "new.txt")); err != nil || string(b) != "made by the chat" {
		t.Errorf("write_file: %v %q (%v)", err, b, got)
	}
	// A document comes back as the file itself, even past the 8 MiB message cap.
	big := make([]byte, 9<<20)
	_ = os.WriteFile(filepath.Join(share, "big.pdf"), big, 0o644)
	doc := call(6, "read_document", map[string]any{"path": filepath.Join(share, "big.pdf")})
	res, _ := doc["result"].(map[string]any)
	content, _ := res["content"].([]any)
	if res["isError"] == true || len(content) != 1 || content[0].(map[string]any)["type"] != "resource" {
		t.Fatalf("read_document over the link = %.300v", doc)
	}
	rc := content[0].(map[string]any)["resource"].(map[string]any)
	if rc["mimeType"] != "application/pdf" || len(rc["blob"].(string)) < 12<<20 {
		t.Errorf("resource = mime %v, blob %d chars", rc["mimeType"], len(rc["blob"].(string)))
	}

	// The audit holds the calls, and the writes with their path; never contents.
	body, _ := os.ReadFile(filepath.Join(r.dir, "audit.log"))
	audit := string(body)
	for _, want := range []string{`"server":"cerea-files"`, `"tool":"write_file"`, `"action":"cerea-files.write_file"`} {
		if !strings.Contains(audit, want) {
			t.Errorf("audit.log lacks %s:\n%s", want, audit)
		}
	}
	if strings.Contains(audit, "made by the chat") || strings.Contains(audit, "hello from the folder") {
		t.Errorf("audit.log holds file content:\n%s", audit)
	}
	if !r.mc.mcp.Configured() {
		t.Error("the machine says mcp")
	}
}

func TestCereaFilesIsOfferedOnlyWithAFolder(t *testing.T) {
	r := filesRig(t, connectorsConfig(t))
	servers := r.sc.req("l", "mcp.list", map[string]any{})["result"].(map[string]any)["servers"].([]any)
	if serverNamed(servers, "cerea-files") != nil {
		t.Errorf("no folder, no connector: %v", servers)
	}
	if res := r.sc.req("o", "mcp.open", map[string]any{"server": "cerea-files"}); res["ok"] != false || res["error"].(map[string]any)["code"] != "not_found" {
		t.Errorf("open with no folder: %v", res)
	}
}

// A folder added while galopin runs appears without a restart; a missing folder does not hide
// the connector; removing the last folder closes its channels and removes it.
func TestCereaFilesFollowsTheFolderList(t *testing.T) {
	r := filesRig(t, connectorsConfig(t))
	hub := r.mc.mcp
	share := t.TempDir()
	if err := filesconn.Save(r.dir, filesconn.Config{Folders: []filesconn.Folder{{Path: filepath.Join(share, "unplugged")}}}); err != nil {
		t.Fatal(err)
	}
	hub.Reload()
	if !hasServer(hub, "cerea-files") {
		t.Fatal("a missing folder is skipped, not fatal: the connector stays")
	}
	ch := r.open("cerea-files")
	if err := filesconn.Save(r.dir, filesconn.Config{}); err != nil {
		t.Fatal(err)
	}
	hub.Reload()
	if hasServer(hub, "cerea-files") {
		t.Error("with no folder left the connector goes")
	}
	for {
		f := r.mcpFrame()
		if closed, _ := f["closed"].(map[string]any); closed != nil && f["channelId"] == ch {
			if closed["reason"] != "config" {
				t.Errorf("closed = %v", closed)
			}
			break
		}
	}
	// The poll notices a changed files.json by itself.
	ctx, cancel := contextWithCancel()
	defer cancel()
	go hub.Watch(ctx)
	if err := filesconn.Save(r.dir, filesconn.Config{Folders: []filesconn.Folder{{Path: share}}}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(15 * time.Second)
	for !hasServer(hub, "cerea-files") {
		if time.Now().After(deadline) {
			t.Fatal("the folder list was not re-read")
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func hasServer(h *mcpconn.Hub, name string) bool {
	for _, s := range h.List() {
		if s.Name == name {
			return true
		}
	}
	return false
}

// The built-in wins its name. With no folder the user's entry is listed as invalid, with the reason;
// with a folder the built-in is listed and says the entry is ignored.
func TestUserEntryNamedCereaFilesDoesNotShadow(t *testing.T) {
	mcpJSON := fmt.Sprintf(`{"mcpServers": {"cerea-files": {"command": %q, "env": {"MCPFAKE_SERVER": "1"}}}}`, os.Args[0])
	r := filesRig(t, mcpJSON)
	var user *mcpconn.ServerView
	for _, s := range r.mc.mcp.List() {
		if s.Name == "cerea-files" {
			s := s
			user = &s
		}
	}
	if user == nil || user.State != "invalid" || user.Detail == nil || !strings.Contains(*user.Detail, "built into galopin") {
		t.Fatalf("the user entry = %+v", user)
	}
	share := t.TempDir()
	r2 := filesRig(t, mcpJSON, filesconn.Folder{Path: share})
	var builtin *mcpconn.ServerView
	for _, s := range r2.mc.mcp.List() {
		if s.Name == "cerea-files" {
			s := s
			builtin = &s
		}
	}
	if builtin == nil || builtin.State != "ready" || builtin.Detail == nil || !strings.Contains(*builtin.Detail, "ignored") {
		t.Fatalf("the built-in = %+v", builtin)
	}
	// It serves files, not the user's command.
	ch := r2.open("cerea-files")
	r2.rpc(ch, 1, "initialize", `{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}`)
	r2.sc.send(map[string]any{"type": "mcp", "channelId": ch, "message": map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"}})
	tools := fmt.Sprint(r2.rpc(ch, 2, "tools/list", `{}`)["result"])
	if !strings.Contains(tools, "list_directory") || strings.Contains(tools, "read_file") {
		t.Errorf("tools = %.200v", tools)
	}
}

// The connectors-only hello and the policy: nothing else about a machine changes.
func TestFilesConnectorDoesNotChangeTheConnectorsHello(t *testing.T) {
	h := buildConnectorsHello(policy.Default())
	if h.Machine.Capabilities["mcp"] != true || h.Machine.Capabilities["files"] != false {
		t.Errorf("capabilities = %v", h.Machine.Capabilities)
	}
}

func contextWithCancel() (ctx context.Context, cancel context.CancelFunc) {
	return context.WithCancel(context.Background())
}
