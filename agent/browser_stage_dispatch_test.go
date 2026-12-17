package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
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
	want := filepath.Join(state, "browser", "stage", id, "a.txt")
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
