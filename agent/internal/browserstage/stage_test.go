package browserstage

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"galopin/internal/files"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const id1 = "0123456789abcdef0123456789abcdef"
const id2 = "fedcba9876543210fedcba9876543210"

func sum(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

func chunk(id, name string, whole []byte, off int64, part []byte) Chunk {
	return Chunk{ID: id, Name: name, Size: int64(len(whole)), SHA256: sum(whole), Offset: off, Data: base64.StdEncoding.EncodeToString(part)}
}

func newStager(t *testing.T) *Stager {
	t.Helper()
	s, err := New(filepath.Join(t.TempDir(), "stage"))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func code(err error) string {
	if e, ok := err.(*Error); ok {
		return e.Code
	}
	return "?"
}

func TestStageWritesInsideItsRootAndRemoves(t *testing.T) {
	s := newStager(t)
	body := []byte("hello, page")
	r, err := s.Put(chunk(id1, "report.txt", body, 0, body[:5]))
	if err != nil || r.Complete || r.Received != 5 {
		t.Fatalf("first chunk: %+v %v", r, err)
	}
	r, err = s.Put(chunk(id1, "report.txt", body, 5, body[5:]))
	if err != nil || !r.Complete {
		t.Fatalf("second chunk: %+v %v", r, err)
	}
	if want := filepath.Join(s.Root(), id1, "report.txt"); r.Path != want {
		t.Fatalf("path %q, want %q", r.Path, want)
	}
	got, _ := os.ReadFile(r.Path)
	if string(got) != string(body) {
		t.Fatalf("content %q", got)
	}
	if st, _ := os.Stat(filepath.Join(s.Root(), id1)); st.Mode().Perm() != 0o700 {
		t.Fatalf("folder mode %v", st.Mode().Perm())
	}
	if st, _ := os.Stat(r.Path); st.Mode().Perm() != 0o600 {
		t.Fatalf("file mode %v", st.Mode().Perm())
	}
	if _, err := os.Stat(filepath.Join(s.Root(), id1, ".part")); err == nil {
		t.Fatal("the temp file is still there")
	}
	removed, err := s.Remove(id1)
	if err != nil || !removed {
		t.Fatalf("remove: %v %v", removed, err)
	}
	if _, err := os.Stat(filepath.Join(s.Root(), id1)); !os.IsNotExist(err) {
		t.Fatal("the stage folder is still there")
	}
	if removed, err = s.Remove(id1); err != nil || removed {
		t.Fatalf("removing twice: %v %v", removed, err)
	}
}

func TestStageRefusesNamesAndIdsThatLeaveTheRoot(t *testing.T) {
	s := newStager(t)
	body := []byte("x")
	for _, name := range []string{"", ".", "..", "../x", "a/b", `a\b`, ".part", "a\x00b", "a\nb", strings.Repeat("n", 300)} {
		if _, err := s.Put(chunk(id1, name, body, 0, body)); code(err) != "invalid" {
			t.Errorf("name %q: %v", name, err)
		}
	}
	for _, id := range []string{"", "..", "../" + id1[3:], strings.ToUpper(id1), id1 + "0", "x"} {
		if _, err := s.Put(chunk(id, "a.txt", body, 0, body)); code(err) != "invalid" {
			t.Errorf("id %q: %v", id, err)
		}
		if _, err := s.Remove(id); code(err) != "invalid" {
			t.Errorf("remove id %q: %v", id, err)
		}
	}
	entries, _ := os.ReadDir(filepath.Dir(s.Root()))
	if len(entries) > 1 { // the root itself at most (it is made at the first stage)
		t.Fatalf("something was written beside the root: %v", entries)
	}
}

func TestStageRespectsTheSizeLimit(t *testing.T) {
	s := newStager(t)
	c := Chunk{ID: id1, Name: "big.bin", Size: MaxFileBytes + 1, SHA256: sum(nil), Offset: 0, Data: ""}
	if _, err := s.Put(c); code(err) != "too_large" {
		t.Fatalf("over the limit: %v", err)
	}
	if s.Has(id1) {
		t.Fatal("a refused stage was kept")
	}
	// A file longer than it announced is dropped.
	body := []byte("abcdef")
	if _, err := s.Put(Chunk{ID: id2, Name: "a", Size: 3, SHA256: sum(body[:3]), Data: base64.StdEncoding.EncodeToString(body)}); code(err) != "invalid" {
		t.Fatalf("longer than announced: %v", err)
	}
	if s.Has(id2) {
		t.Fatal("an overlong stage was kept")
	}
}

func TestStageChecksOrderAndHash(t *testing.T) {
	s := newStager(t)
	body := []byte("0123456789")
	if _, err := s.Put(chunk(id1, "a", body, 3, body[3:])); code(err) != "not_found" {
		t.Fatalf("a chunk with no start: %v", err)
	}
	if _, err := s.Put(chunk(id1, "a", body, 0, body[:4])); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Put(chunk(id1, "a", body, 6, body[6:])); code(err) != "invalid" {
		t.Fatalf("out of order: %v", err)
	}
	if s.Has(id1) {
		t.Fatal("an out-of-order stage was kept")
	}
	wrong := Chunk{ID: id2, Name: "a", Size: 3, SHA256: sum([]byte("zzz")), Data: base64.StdEncoding.EncodeToString([]byte("abc"))}
	if _, err := s.Put(wrong); code(err) != "invalid" {
		t.Fatalf("wrong hash: %v", err)
	}
	if _, err := os.Stat(filepath.Join(s.Root(), id2)); !os.IsNotExist(err) {
		t.Fatal("a file with the wrong hash was kept")
	}
}

func TestStageLimitsOpenStagesAndSweepsOldOnes(t *testing.T) {
	s := newStager(t)
	now := time.Now()
	s.now = func() time.Time { return now }
	body := []byte("abcd")
	for i := 0; i < MaxStages; i++ {
		id := strings.Repeat("0", 31) + string("0123456789abcdef"[i])
		if _, err := s.Put(chunk(id, "a", body, 0, body[:2])); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Put(chunk(id1, "a", body, 0, body[:2])); code(err) != "too_large" {
		t.Fatalf("one too many: %v", err)
	}
	now = now.Add(MaxAge + time.Minute)
	if _, err := s.Put(chunk(id1, "a", body, 0, body[:2])); err != nil {
		t.Fatalf("after the sweep: %v", err)
	}
	entries, _ := os.ReadDir(s.Root())
	if len(entries) != 1 {
		t.Fatalf("old stages are still on disk: %d", len(entries))
	}
}

func TestNewRemovesWhatAnEarlierRunLeft(t *testing.T) {
	root := filepath.Join(t.TempDir(), "stage")
	if err := os.MkdirAll(filepath.Join(root, id1), 0o700); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(root, id1, "old.txt"), []byte("x"), 0o600)
	if _, err := New(root); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(root); len(entries) != 0 {
		t.Fatalf("left over: %v", entries)
	}
}

func TestPutFileCopiesIntoAStageAndRefusesWhatGrewOrIsTooBig(t *testing.T) {
	s := newStager(t)
	src := filepath.Join(t.TempDir(), "in.txt")
	_ = os.WriteFile(src, []byte("hello"), 0o600)
	open := func() *os.File {
		f, err := os.Open(src)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	r, err := s.PutFile(id1, open(), 5, "in.txt")
	if err != nil || !r.Complete || r.Path != filepath.Join(s.Root(), id1, "in.txt") {
		t.Fatalf("%+v %v", r, err)
	}
	if got, _ := os.ReadFile(r.Path); string(got) != "hello" {
		t.Fatalf("content %q", got)
	}
	if st, _ := os.Stat(r.Path); st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode().Perm())
	}
	// it is a stage like any other
	if removed, _ := s.Remove(id1); !removed {
		t.Fatal("not removable")
	}
	// announced size smaller than the file (it grew), larger (it shrank), over the limit, bad name
	if _, err := s.PutFile(id2, open(), 3, "in.txt"); code(err) != "invalid" {
		t.Fatalf("grew: %v", err)
	}
	if _, err := s.PutFile(id2, open(), 9, "in.txt"); code(err) != "invalid" {
		t.Fatalf("shrank: %v", err)
	}
	if _, err := s.PutFile(id2, open(), MaxFileBytes+1, "in.txt"); code(err) != "too_large" {
		t.Fatalf("too big: %v", err)
	}
	if _, err := s.PutFile(id2, open(), 5, "../x"); code(err) != "invalid" {
		t.Fatalf("name: %v", err)
	}
	if entries, _ := os.ReadDir(s.Root()); len(entries) != 0 {
		t.Fatalf("a refused copy left %v", entries)
	}
}

// The Playwright engine's output folder is also where downloads are read from, by plain top-level
// file name. The staging folder sits inside it, and must never be a regular file of that folder:
// a stage is reachable only by naming `stage/<id>/<file>`, which a plain name cannot.
func TestTheStageFolderIsNotATopLevelRegularFileOfTheOutputFolder(t *testing.T) {
	out := t.TempDir()
	s, err := New(filepath.Join(out, "stage"))
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("staged")
	if _, err := s.Put(chunk(id1, "report.txt", body, 0, body)); err != nil {
		t.Fatal(err)
	}
	svc := files.New(nil)
	for _, name := range []string{"stage", "stage/" + id1, id1} {
		if f, _, err := svc.OpenRegular(out, name); err == nil {
			f.Close()
			t.Errorf("%q opened as a regular file of the output folder", name)
		}
	}
}

// A computer that never uploads keeps no browser folders: the files connector appears when the
// browser's output folder exists, so staging must not create it at start (found when #670 and
// #671 were merged together: every connectors-only machine listed cerea-files).
func TestNewCreatesNothingUntilTheFirstStage(t *testing.T) {
	out := filepath.Join(t.TempDir(), "playwright-out")
	s, err := New(filepath.Join(out, "stage"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(out); !os.IsNotExist(err) {
		t.Fatalf("New created %s", out)
	}
	if s.Has("00000000000000000000000000000001") {
		t.Fatal("unexpected stage")
	}
}
