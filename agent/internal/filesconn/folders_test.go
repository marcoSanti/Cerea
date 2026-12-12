package filesconn

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestFolderListRoundTrip(t *testing.T) {
	dir := t.TempDir()
	c, err := Load(dir)
	if err != nil || len(c.Folders) != 0 {
		t.Fatalf("empty load = %+v, %v", c, err)
	}
	c.Add("/a", false)
	c.Add("/b", true)
	c.Add("/a", true)
	if len(c.Folders) != 2 || !c.Folders[0].Write {
		t.Fatalf("add = %+v", c)
	}
	if !c.SetWrite("/a", false) || c.SetWrite("/zz", true) {
		t.Error("SetWrite")
	}
	if !c.Remove("/b") || c.Remove("/b") {
		t.Error("Remove")
	}
	if err := Save(dir, c); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		st, _ := os.Stat(filepath.Join(dir, FileName))
		if st.Mode().Perm() != 0o600 {
			t.Errorf("mode = %v", st.Mode().Perm())
		}
	}
	got, err := Load(dir)
	if err != nil || len(got.Folders) != 1 || got.Folders[0] != (Folder{Path: "/a"}) {
		t.Errorf("round trip = %+v, %v", got, err)
	}
	if err := os.WriteFile(filepath.Join(dir, FileName), []byte("{nope"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(dir); err == nil {
		t.Error("a corrupt list must be an error, never an empty list")
	}
}

func TestNormalizePath(t *testing.T) {
	d := t.TempDir()
	got, err := NormalizePath(d+"/x/..", true)
	if err != nil || got != filepath.Clean(d) {
		t.Errorf("normalize = %q, %v", got, err)
	}
	if _, err := NormalizePath(filepath.Join(d, "nope"), true); err == nil {
		t.Error("a missing folder must be refused")
	}
	f := filepath.Join(d, "f")
	_ = os.WriteFile(f, nil, 0o600)
	if _, err := NormalizePath(f, true); err == nil {
		t.Error("a file must be refused")
	}
	if p, err := NormalizePath(filepath.Join(d, "gone"), false); err != nil || p == "" {
		t.Errorf("remove may name a missing folder: %q %v", p, err)
	}
	if h, err := NormalizePath("~", true); err != nil || !filepath.IsAbs(h) {
		t.Errorf("~ = %q, %v", h, err)
	}
	if _, err := NormalizePath(" ", false); err == nil {
		t.Error("empty")
	}
}
