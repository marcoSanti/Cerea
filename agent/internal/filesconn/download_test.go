package filesconn

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func downloadRig(t *testing.T) (*rig, string, string) {
	t.Helper()
	out := t.TempDir()
	shared := t.TempDir()
	if err := os.WriteFile(filepath.Join(shared, "secret.txt"), []byte("not a download"), 0o600); err != nil {
		t.Fatal(err)
	}
	r := &rig{t: t}
	r.roots = []Root{{Path: shared, Kind: KindFolder}}
	srv := New(Options{Source: func() []Root { return r.roots }, Downloads: func() string { return out }})
	cs, err := srv.Connect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	r.cs = cs
	return r, out, shared
}

func TestReadDownloadServesPiecesOfOneFolderOnly(t *testing.T) {
	r, out, shared := downloadRig(t)
	body := []byte(strings.Repeat("0123456789", 100))
	if err := os.WriteFile(filepath.Join(out, "report.csv"), body, 0o600); err != nil {
		t.Fatal(err)
	}
	var info struct {
		Size   int64  `json:"size"`
		Sha256 string `json:"sha256"`
	}
	if err := json.Unmarshal([]byte(r.ok("read_download", map[string]any{"name": "report.csv", "length": 0})), &info); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(body)
	if info.Size != int64(len(body)) || info.Sha256 != hex.EncodeToString(sum[:]) {
		t.Fatalf("info %+v", info)
	}
	var piece struct {
		Offset int64  `json:"offset"`
		Length int    `json:"length"`
		Eof    bool   `json:"eof"`
		Base64 string `json:"base64"`
	}
	if err := json.Unmarshal([]byte(r.ok("read_download", map[string]any{"name": "report.csv", "offset": 900, "length": 500})), &piece); err != nil {
		t.Fatal(err)
	}
	got, _ := base64.StdEncoding.DecodeString(piece.Base64)
	if !piece.Eof || piece.Length != 100 || string(got) != string(body[900:]) {
		t.Fatalf("piece %+v", piece)
	}
	// Nothing outside the download folder, however it is spelled.
	for _, name := range []string{
		filepath.Join(shared, "secret.txt"), "../" + filepath.Base(shared) + "/secret.txt", "..", ".", ".hidden", "sub/x", "",
	} {
		if msg, isErr := r.call("read_download", map[string]any{"name": name, "length": 10}); !isErr {
			t.Errorf("name %q was served: %s", name, msg)
		}
	}
	// A folder is not a file; a missing file says so.
	if err := os.Mkdir(filepath.Join(out, "dir"), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"dir", "missing.pdf"} {
		if _, isErr := r.call("read_download", map[string]any{"name": name, "length": 10}); !isErr {
			t.Errorf("%q was served", name)
		}
	}
}

func TestReadDownloadRefusesALinkOutOfTheFolder(t *testing.T) {
	r, out, shared := downloadRig(t)
	if err := os.Symlink(filepath.Join(shared, "secret.txt"), filepath.Join(out, "link.txt")); err != nil {
		t.Skip("no symlinks here")
	}
	if msg, isErr := r.call("read_download", map[string]any{"name": "link.txt", "length": 10}); !isErr {
		t.Fatalf("a link out of the folder was served: %s", msg)
	}
}

func TestReadDownloadIsOnlyListedWithAFolderAndPresentWithoutSharedFolders(t *testing.T) {
	for _, ti := range Tools() {
		if ti.Name == "read_download" {
			t.Fatal("the static tool list must not include read_download")
		}
	}
	dir := t.TempDir()
	srv := New(Options{Downloads: func() string { return dir }})
	if !srv.Present() {
		t.Fatal("a downloads folder alone should make the connector present")
	}
	if New(Options{Downloads: func() string { return "" }}).Present() {
		t.Fatal("no folder, no connector")
	}
}
