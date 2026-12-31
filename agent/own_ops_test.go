package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"galopin/internal/decide"
	"galopin/internal/policy"
)

const ownMarker = "zz-own-marker"

// homeWorkspace is a machine whose workspace is the home folder, which holds galopin's
// config folder, with "alias" a link to it and "link.json" a link to one of its files.
func homeWorkspace(t *testing.T) (mc *machine, wsID, home string) {
	t.Helper()
	mc, wsID, home, _ = transferMachine(t, policy.Default(), newFakeTransferCerea(t))
	t.Setenv("HOME", home)
	state := filepath.Join(home, ".config", "galopin")
	if err := os.MkdirAll(state, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{filepath.Join(state, "credentials.json"), filepath.Join(home, "notes.txt")} {
		if err := os.WriteFile(p, []byte(ownMarker+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	mc.ownPaths = ownPaths(state, filepath.Join(state, "credentials.json"), filepath.Join(state, "mcp.json"))
	mc.protected = decide.NewProtected(home, state)
	if runtime.GOOS != "windows" {
		for name, to := range map[string]string{"alias": ".config/galopin", "link.json": ".config/galopin/credentials.json"} {
			if err := os.Symlink(to, filepath.Join(home, name)); err != nil {
				t.Fatal(err)
			}
		}
	}
	return mc, wsID, home
}

var ownNames = []string{".config/galopin/credentials.json", "alias/credentials.json", "link.json"}

func handleJSON(t *testing.T, mc *machine, op string, args map[string]any) (string, string) {
	t.Helper()
	res, operr := mc.Handle(context.Background(), op, mustJSONArgs(t, args))
	if operr != nil {
		return "", operr.Code
	}
	b, err := json.Marshal(res)
	if err != nil {
		t.Fatal(err)
	}
	return string(b), ""
}

func TestEveryFileOpRefusesGalopinsOwnFiles(t *testing.T) {
	mc, wsID, home := homeWorkspace(t)
	rev := "x"
	for _, name := range ownNames {
		for op, args := range map[string]map[string]any{
			"files.stat":     {},
			"files.read":     {},
			"files.download": {},
			"files.write":    {"content": "x", "encoding": "utf-8", "baseRevision": rev},
			"files.delete":   {"baseRevision": rev},
		} {
			args["workspaceId"], args["path"] = wsID, name
			if _, code := handleJSON(t, mc, op, args); code != "forbidden" {
				t.Errorf("%s %s = %q, want forbidden", op, name, code)
			}
		}
	}
	for _, dir := range []string{".config/galopin", "alias"} {
		if _, code := handleJSON(t, mc, "files.zip.begin", map[string]any{"workspaceId": wsID, "path": dir}); code != "forbidden" {
			t.Errorf("zip %s = %q, want forbidden", dir, code)
		}
		if _, code := handleJSON(t, mc, "files.upload.begin", uploadArgs(wsID, dir, "new.json")); code != "forbidden" {
			t.Errorf("upload into %s = %q, want forbidden", dir, code)
		}
	}
	assertAbsent(t, filepath.Join(home, ".config", "galopin", "new.json"))
	// An ordinary file is served as before, and a listing still shows the names.
	if _, code := handleJSON(t, mc, "files.read", map[string]any{"workspaceId": wsID, "path": "notes.txt"}); code != "" {
		t.Errorf("read notes.txt = %q", code)
	}
	list, code := handleJSON(t, mc, "files.list", map[string]any{"workspaceId": wsID, "path": ".config/galopin"})
	if code != "" || !strings.Contains(list, "credentials.json") || !strings.Contains(list, `"redacted":true`) {
		t.Errorf("list = %s %q, want the name, marked", list, code)
	}
}

func TestZipFindAndGrepSkipGalopinsOwnFiles(t *testing.T) {
	mc, wsID, _ := homeWorkspace(t)
	found, code := handleJSON(t, mc, "files.find", map[string]any{"workspaceId": wsID, "query": "json"})
	if code != "" || strings.Contains(found, "credentials") {
		t.Errorf("find = %s %q, want no file of galopin's", found, code)
	}
	grep, code := handleJSON(t, mc, "files.grep", map[string]any{"workspaceId": wsID, "pattern": ownMarker})
	if code != "" || strings.Contains(grep, "credentials") || !strings.Contains(grep, "notes.txt") {
		t.Errorf("grep = %s %q, want notes.txt alone", grep, code)
	}
	info, err := mc.files.ZipBegin(mustWorkspace(t, mc, wsID), ".")
	if err != nil {
		t.Fatal(err)
	}
	var whole []byte
	for {
		chunk, err := mc.files.ZipRead(info.ID, 1<<20)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := base64.StdEncoding.DecodeString(chunk.Content)
		whole = append(whole, b...)
		if chunk.EOF {
			break
		}
	}
	z, err := zip.NewReader(bytes.NewReader(whole), int64(len(whole)))
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, f := range z.File {
		if strings.HasSuffix(f.Name, "SKIPPED.txt") {
			continue
		}
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(r)
		r.Close()
		if strings.Contains(string(body), ownMarker) {
			names = append(names, filepath.Base(f.Name))
		}
	}
	if !slices.Equal(names, []string{"notes.txt"}) {
		t.Errorf("zipped files holding the marker = %v, want notes.txt alone", names)
	}
}

func TestGitOpsRefuseGalopinsOwnFiles(t *testing.T) {
	mc, wsID, home := homeWorkspace(t)
	for _, args := range [][]string{{"init", "-q"}, {"add", "-f", ".config/galopin/credentials.json", "notes.txt"}} {
		if out, err := exec.Command("git", append([]string{"-C", home}, args...)...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	for _, name := range ownNames {
		for _, staged := range []bool{false, true} {
			if _, code := handleJSON(t, mc, "git.diff", map[string]any{"workspaceId": wsID, "path": name, "staged": staged}); code != "forbidden" {
				t.Errorf("git.diff %s staged=%v = %q, want forbidden", name, staged, code)
			}
		}
	}
	if err := os.WriteFile(filepath.Join(home, ".config", "galopin", "credentials.json"), []byte("changed"), 0o600); err != nil {
		t.Fatal(err)
	}
	for op, path := range map[string]string{"git.stage": ".config", "git.unstage": ".config"} {
		if _, code := handleJSON(t, mc, op, map[string]any{"workspaceId": wsID, "paths": []string{path}}); code != "forbidden" {
			t.Errorf("%s %s = %q, want forbidden", op, path, code)
		}
	}
}

func mustWorkspace(t *testing.T, mc *machine, id string) string {
	t.Helper()
	w, ok := mc.workspaces.Get(id)
	if !ok {
		t.Fatal("no workspace")
	}
	return w.Path
}
