package files

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestReadWholeRefusesAFileChangedWhileItWasRead(t *testing.T) {
	root := t.TempDir()
	p := filepath.Join(root, "a.bin")
	if err := os.WriteFile(p, []byte{0, 1, 2}, 0o644); err != nil {
		t.Fatal(err)
	}
	s := New(nil)

	body, rev, size, err := s.ReadWhole(root, "a.bin", 10)
	if err != nil || size != 3 || len(body) != 3 {
		t.Fatalf("read = %v %d, %v", body, size, err)
	}
	st, err := s.Stat(root, "a.bin")
	if err != nil || st.Revision != rev {
		t.Fatalf("revision = %q, want %q (%v)", rev, st.Revision, err)
	}
	if _, _, size, err := s.ReadWhole(root, "a.bin", 2); !errors.Is(err, ErrTooLarge) || size != 3 {
		t.Fatalf("over the cap = %d, %v", size, err)
	}

	afterRead = func() { _ = os.WriteFile(p, []byte{9, 9, 9, 9}, 0o644) }
	t.Cleanup(func() { afterRead = func() {} })
	if body, _, _, err := s.ReadWhole(root, "a.bin", 10); err == nil {
		t.Fatalf("a changed file was returned: %v", body)
	}
}
