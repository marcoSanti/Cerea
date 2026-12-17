package filesconn

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// TestSmokeReadDownload is the desktop smoke's (desktop/scripts/smoke-playwright.mjs) check of
// read_download against a folder a real Playwright download landed in. It does nothing outside
// that smoke, which sets CEREA_SMOKE_DOWNLOADS (the real playwright-out folder), the file name
// and its sha256.
func TestSmokeReadDownload(t *testing.T) {
	out, name, want := os.Getenv("CEREA_SMOKE_DOWNLOADS"), os.Getenv("CEREA_SMOKE_NAME"), os.Getenv("CEREA_SMOKE_SHA256")
	if out == "" {
		t.Skip("only run by the desktop smoke")
	}
	r := &rig{t: t}
	srv := New(Options{Source: func() []Root { return nil }, Downloads: func() string { return out }})
	cs, err := srv.Connect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	r.cs = cs
	var info struct {
		Size   int64  `json:"size"`
		Sha256 string `json:"sha256"`
	}
	if err := json.Unmarshal([]byte(r.ok("read_download", map[string]any{"name": name, "length": 0})), &info); err != nil {
		t.Fatal(err)
	}
	if info.Size != 8 || info.Sha256 != want {
		t.Fatalf("info %+v, want size 8 sha %s", info, want)
	}
	var piece struct{ Base64 string }
	if err := json.Unmarshal([]byte(r.ok("read_download", map[string]any{"name": name, "length": 100})), &piece); err != nil {
		t.Fatal(err)
	}
	if b, _ := base64.StdEncoding.DecodeString(piece.Base64); string(b) != "a,b\n1,2\n" {
		t.Fatalf("bytes %q", b)
	}
	// The real folder holds the engine's staging folder (stage/<id>/<name>) and may hold traces.
	entries, _ := os.ReadDir(out)
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	t.Logf("playwright-out holds %s", strings.Join(names, ", "))
	for _, bad := range []string{"stage", "stage/0123456789abcdef0123456789abcdef/invoice.txt", "../x", ".x", "traces"} {
		if msg, isErr := r.call("read_download", map[string]any{"name": bad, "length": 10}); !isErr {
			t.Errorf("name %q was served: %s", bad, msg)
		}
	}
}
