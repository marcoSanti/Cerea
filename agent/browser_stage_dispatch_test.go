package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"galopin/internal/filesconn"
	"galopin/internal/link"
	"os"
	"path/filepath"
	"testing"
)

func stageArgs(t *testing.T, id, name string, body []byte) json.RawMessage {
	t.Helper()
	h := sha256.Sum256(body)
	b, _ := json.Marshal(map[string]any{
		"id": id, "name": name, "size": len(body), "sha256": hex.EncodeToString(h[:]),
		"offset": 0, "data": base64.StdEncoding.EncodeToString(body),
	})
	return b
}

func TestBrowserStageOpsWriteInsideTheBrowserStateAndRemove(t *testing.T) {
	state := t.TempDir()
	mc := newTestMachine(t, &fxStubBackend{})
	if err := mc.AttachBrowserStage(state); err != nil {
		t.Fatal(err)
	}
	id := "0123456789abcdef0123456789abcdef"
	res, operr := mc.Handle(context.Background(), "browser.stage", stageArgs(t, id, "a.txt", []byte("hi")))
	if operr != nil {
		t.Fatal(operr)
	}
	b, _ := json.Marshal(res)
	var got struct {
		Complete bool   `json:"complete"`
		Path     string `json:"path"`
	}
	_ = json.Unmarshal(b, &got)
	want := filepath.Join(state, "browser", "playwright-out", "stage", id, "a.txt")
	if !got.Complete || got.Path != want {
		t.Fatalf("result %s, want path %s", b, want)
	}
	if data, _ := os.ReadFile(want); string(data) != "hi" {
		t.Fatalf("content %q", data)
	}
	if _, operr := mc.Handle(context.Background(), "browser.stage", stageArgs(t, id[:30]+"..", "a.txt", []byte("hi"))); operr == nil || operr.Code != "invalid" {
		t.Fatalf("a bad id: %+v", operr)
	}
	if _, operr := mc.Handle(context.Background(), "browser.stage", stageArgs(t, "ffffffffffffffffffffffffffffffff", "../x", []byte("hi"))); operr == nil || operr.Code != "invalid" {
		t.Fatalf("a bad name: %+v", operr)
	}
	if _, operr := mc.Handle(context.Background(), "browser.unstage", json.RawMessage(`{"id":"`+id+`"}`)); operr != nil {
		t.Fatal(operr)
	}
	if _, err := os.Stat(want); !os.IsNotExist(err) {
		t.Fatal("the staged file is still there")
	}
}

func TestBrowserStageIsServedWithoutABackend(t *testing.T) {
	mc := &machine{}
	if err := mc.AttachBrowserStage(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	if _, operr := mc.Handle(context.Background(), "browser.unstage", json.RawMessage(`{"id":"0123456789abcdef0123456789abcdef"}`)); operr != nil {
		t.Fatalf("a connectors-only machine refused it: %+v", operr)
	}
}

func TestBrowserStageSharedCopiesOnlyFilesOfSharedFolders(t *testing.T) {
	state, shared, other := t.TempDir(), t.TempDir(), t.TempDir()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(filepath.Join(shared, "invoice.pdf"), []byte("%PDF-invoice"), 0o600))
	must(os.WriteFile(filepath.Join(shared, ".hidden"), []byte("x"), 0o600))
	must(os.WriteFile(filepath.Join(shared, "id_rsa"), []byte("key"), 0o600))
	must(os.WriteFile(filepath.Join(other, "secret.txt"), []byte("no"), 0o600))
	must(os.Symlink(filepath.Join(other, "secret.txt"), filepath.Join(shared, "link.txt")))
	mc := &machine{}
	must(mc.AttachBrowserStage(state))
	mc.sharedFiles = filesconn.New(filesconn.Options{
		Source: func() []filesconn.Root { return []filesconn.Root{{Path: shared, Kind: filesconn.KindFolder}} },
		Deny:   []string{"id_rsa"},
	})
	call := func(id, path string) (any, *link.OpError) {
		b, _ := json.Marshal(map[string]string{"id": id, "path": path})
		return mc.Handle(context.Background(), "browser.stageShared", b)
	}
	res, operr := call("0123456789abcdef0123456789abcdef", filepath.Join(shared, "invoice.pdf"))
	if operr != nil {
		t.Fatal(operr)
	}
	b, _ := json.Marshal(res)
	var got struct {
		Complete bool   `json:"complete"`
		Path     string `json:"path"`
	}
	_ = json.Unmarshal(b, &got)
	want := filepath.Join(state, "browser", "playwright-out", "stage", "0123456789abcdef0123456789abcdef", "invoice.pdf")
	if !got.Complete || got.Path != want {
		t.Fatalf("result %s, want path %s", b, want)
	}
	if data, _ := os.ReadFile(want); string(data) != "%PDF-invoice" {
		t.Fatalf("content %q", data)
	}
	n := 0
	for _, p := range []string{
		filepath.Join(other, "secret.txt"),                // outside every shared folder
		filepath.Join(shared, ".hidden"),                  // dot name
		filepath.Join(shared, "id_rsa"),                   // deny list
		filepath.Join(shared, "link.txt"),                 // a link out of the folder
		filepath.Join(shared, "..", filepath.Base(other)), // traversal
		shared, // a folder
		"relative.txt",
	} {
		n++
		id := fmt.Sprintf("%032x", n)
		if _, operr := call(id, p); operr == nil {
			t.Errorf("%s was staged", p)
		}
		if _, err := os.Stat(filepath.Join(state, "browser", "playwright-out", "stage", id)); err == nil {
			t.Errorf("%s left a stage behind", p)
		}
	}
}
