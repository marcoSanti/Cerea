package filesconn

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"galopin/internal/files"
)

type undoRig struct {
	*rig
	srv  *Server
	dir  string // the shared folder
	undo string // the store
}

func newUndoRig(t *testing.T, store string, deny []string) *undoRig {
	t.Helper()
	dir, root := folder(t, true)
	if store == "" {
		store = filepath.Join(t.TempDir(), "undo")
	}
	r := &undoRig{rig: &rig{t: t, roots: []Root{root}}, dir: dir, undo: store}
	r.srv = New(Options{
		Source:  func() []Root { return r.roots },
		Deny:    deny,
		UndoDir: store,
		Audit:   func(op, path string, size int, outcome string) { r.audit = append(r.audit, op+" "+outcome) },
	})
	cs, err := r.srv.Connect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	r.cs = cs
	return r
}

// replace overwrites path with body and answers the change's undo id ("" when
// the result names none).
func (r *undoRig) replace(path string, body []byte) string {
	r.t.Helper()
	meta, isErr := r.meta("write_file", map[string]any{"path": path, "content": b64(body), "encoding": "base64", "overwrite": true})
	if isErr {
		r.t.Fatalf("write_file %s failed", path)
	}
	return undoIDOf(meta)
}

func undoIDOf(meta mcp.Meta) string {
	u, _ := meta[metaUndo].(map[string]any)
	id, _ := u["id"].(string)
	return id
}

// undoCode calls undo_change and answers the error code ("" when it restored).
func (r *undoRig) undoCode(id string) string {
	r.t.Helper()
	meta, isErr := r.meta("undo_change", map[string]any{"id": id})
	code, _ := meta[metaUndoError].(string)
	if isErr != (code != "") {
		r.t.Fatalf("undo_change: isError %v with code %q", isErr, code)
	}
	return code
}

func put(t *testing.T, path string, body []byte) {
	t.Helper()
	if err := os.WriteFile(path, body, 0o644); err != nil {
		t.Fatal(err)
	}
}

func holds(t *testing.T, path string, want []byte) {
	t.Helper()
	got, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(got, want) {
		t.Fatalf("%s holds %d bytes (%v), want %d", path, len(got), err, len(want))
	}
}

func stored(t *testing.T, dir string) []string {
	t.Helper()
	names, _ := os.ReadDir(dir)
	var out []string
	for _, n := range names {
		out = append(out, n.Name())
	}
	return out
}

func TestUndoRestoresTheReplacedBytesAndMode(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "report.docx")
	old := binary(1 << 20)
	put(t, p, old)
	if err := os.Chmod(p, 0o640); err != nil {
		t.Fatal(err)
	}
	id := r.replace(p, []byte("new"))
	if !undoID.MatchString(id) {
		t.Fatalf("id %q", id)
	}
	if runtime.GOOS != "windows" {
		for path, want := range map[string]os.FileMode{r.undo: 0o700, filepath.Join(r.undo, id+".data"): 0o600, filepath.Join(r.undo, id+".json"): 0o600} {
			if info, err := os.Stat(path); err != nil || info.Mode().Perm() != want {
				t.Fatalf("%s: %v %v, want %v", path, info, err, want)
			}
		}
	}
	if code := r.undoCode(id); code != "" {
		t.Fatalf("refused: %s", code)
	}
	holds(t, p, old)
	if info, _ := os.Stat(p); runtime.GOOS != "windows" && info.Mode().Perm() != 0o640 {
		t.Fatalf("mode %v", info.Mode())
	}
	if left := stored(t, r.undo); len(left) != 1 || left[0] != id+".json" {
		t.Fatalf("still kept: %v", left)
	}
	if got := r.audit[len(r.audit)-1]; got != "undo_change ok" {
		t.Fatalf("audit %q", got)
	}
}

func TestEditFileCanBeUndoneAndNewFilesCannot(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.txt")
	meta, _ := r.meta("write_file", map[string]any{"path": p, "content": "one two"})
	if meta[metaUndo] != nil || len(stored(t, r.undo)) != 0 {
		t.Fatal("a new file has nothing to undo")
	}
	meta, _ = r.meta("edit_file", map[string]any{"path": p, "old": "two", "new": "three"})
	id := undoIDOf(meta)
	if u := meta[metaUndo].(map[string]any); u["path"] != p {
		t.Fatalf("path %v", u["path"])
	}
	if code := r.undoCode(id); code != "" {
		t.Fatal(code)
	}
	holds(t, p, []byte("one two"))
	r.ok("move_file", map[string]any{"source": p, "destination": p + ".bak"})
}

func TestUndoRefusesAFileThatIsNotAsTheChangeLeftIt(t *testing.T) {
	for name, change := range map[string]func(t *testing.T, p string){
		"changed": func(t *testing.T, p string) { put(t, p, []byte("someone else's")) },
		"deleted": func(t *testing.T, p string) { _ = os.Remove(p) },
		"moved":   func(t *testing.T, p string) { _ = os.Rename(p, p+".away") },
	} {
		t.Run(name, func(t *testing.T) {
			r := newUndoRig(t, "", nil)
			p := filepath.Join(r.dir, "a.txt")
			put(t, p, []byte("old"))
			id := r.replace(p, []byte("new"))
			change(t, p)
			before, _ := os.ReadFile(p)
			out, isErr := r.call("undo_change", map[string]any{"id": id})
			if !isErr || !strings.Contains(out, "changed again since") {
				t.Fatalf("said %q", out)
			}
			after, err := os.ReadFile(p)
			if !bytes.Equal(before, after) || (name != "changed" && !os.IsNotExist(err)) {
				t.Fatal("something was written")
			}
		})
	}
}

func TestUndoFollowsTheRulesOfAWriteNow(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	id := r.replace(p, []byte("new"))
	root := r.roots[0]
	r.roots = []Root{{Path: r.dir, Write: false, Kind: KindFolder}}
	if code := r.undoCode(id); code != "folder" {
		t.Fatalf("read-only: %q", code)
	}
	r.roots = nil
	if code := r.undoCode(id); code != "folder" {
		t.Fatalf("unshared: %q", code)
	}
	holds(t, p, []byte("new"))

	// The same store under a policy that now denies the file.
	denied := newUndoRig(t, r.undo, []string{"a.txt"})
	denied.roots = []Root{root}
	if code := denied.undoCode(id); code != "folder" {
		t.Fatalf("denied: %q", code)
	}
	holds(t, p, []byte("new"))

	r.roots = []Root{root}
	if code := r.undoCode(id); code != "" {
		t.Fatalf("shared again: %q", code)
	}
	holds(t, p, []byte("old"))
}

func TestUndoWritesNothingThroughAFolderTurnedIntoALink(t *testing.T) {
	r := newUndoRig(t, "", nil)
	sub := filepath.Join(r.dir, "sub")
	p := filepath.Join(sub, "a.txt")
	write(t, p, "old")
	id := r.replace(p, []byte("new"))
	if err := os.Rename(sub, sub+"2"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(sub+"2", sub); err != nil {
		t.Skip(err)
	}
	if code := r.undoCode(id); code != "changed" {
		t.Fatalf("%q", code)
	}
	holds(t, p, []byte("new"))
}

func TestTwoChangesAreUndoneNewestFirst(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("first"))
	one := r.replace(p, []byte("second"))
	two := r.replace(p, []byte("third"))
	if code := r.undoCode(one); code != "changed" {
		t.Fatalf("the older one first: %q", code)
	}
	if code := r.undoCode(two); code != "" {
		t.Fatal(code)
	}
	holds(t, p, []byte("second"))
	if code := r.undoCode(one); code != "" {
		t.Fatal(code)
	}
	holds(t, p, []byte("first"))
}

func TestUndoTwiceAtOnceRestoresOnce(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	id := r.replace(p, []byte("new"))
	codes := make([]string, 6)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := r.srv.undoChange(context.Background(), []byte(`{"id":"`+id+`"}`))
			if err != nil {
				t.Error(err)
				return
			}
			codes[i], _ = res.Meta[metaUndoError].(string)
		}()
	}
	wg.Wait()
	ok := 0
	for _, c := range codes {
		if c == "" {
			ok++
		}
	}
	// One restores; the others find it done.
	if ok != len(codes) || len(r.audit) != 2 {
		t.Fatalf("codes %v", codes)
	}
	holds(t, p, []byte("old"))
}

func TestCopiesExpireAfterThirtyDays(t *testing.T) {
	r := newUndoRig(t, "", nil)
	at := time.Now()
	r.srv.undo.now = func() time.Time { return at }
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	id := r.replace(p, []byte("new"))
	at = at.Add(undoMaxAge - time.Minute)
	r.srv.undo.sweep("")
	if len(stored(t, r.undo)) != 2 {
		t.Fatal("expired too early")
	}
	at = at.Add(2 * time.Minute)
	if code := r.undoCode(id); code != "gone" {
		t.Fatalf("an expired id: %q", code)
	}
	// The sweeper removes it, on a computer where nothing else happens.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r.srv.RunUndoSweeper(ctx)
	if left := stored(t, r.undo); len(left) != 0 {
		t.Fatalf("still kept: %v", left)
	}
	holds(t, p, []byte("new"))
}

func TestOldestCopiesGoBeyondTheSizeLimit(t *testing.T) {
	r := newUndoRig(t, "", nil)
	at := time.Now()
	r.srv.undo.now = func() time.Time { at = at.Add(time.Second); return at }
	r.srv.undo.maxBytes = 25
	var ids []string
	for i, name := range []string{"a", "b", "c"} {
		p := filepath.Join(r.dir, name)
		put(t, p, binary(10+i))
		ids = append(ids, r.replace(p, []byte("x")))
	}
	if code := r.undoCode(ids[0]); code != "gone" {
		t.Fatalf("oldest: %q", code)
	}
	for _, id := range ids[1:] {
		if code := r.undoCode(id); code != "" {
			t.Fatalf("newer: %q", code)
		}
	}
	// The one just made stays even when it is larger than the limit alone.
	p := filepath.Join(r.dir, "big")
	put(t, p, binary(100))
	if code := r.undoCode(r.replace(p, []byte("x"))); code != "" {
		t.Fatalf("just made: %q", code)
	}
}

func TestLeftoversOfACrashGo(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	id := r.replace(p, []byte("new"))
	half := strings.Repeat("a", 32)
	alone := strings.Repeat("b", 32)
	bare := strings.Repeat("c", 32)
	if err := r.srv.undo.save(undoEntry{ID: half, Path: p, Time: time.Now()}); err != nil {
		t.Fatal(err)
	}
	for _, n := range []string{half + ".data", alone + ".data", bare + ".json", "." + id + ".json-1.tmp"} {
		put(t, filepath.Join(r.undo, n), []byte("{}"))
	}
	// Young ones may be a write in progress.
	r.srv.undo.sweep("")
	if n := len(stored(t, r.undo)); n != 7 {
		t.Fatalf("%d files: %v", n, stored(t, r.undo))
	}
	r.srv.undo.now = func() time.Time { return time.Now().Add(undoStale + time.Minute) }
	r.srv.undo.sweep("")
	if left := stored(t, r.undo); len(left) != 2 {
		t.Fatalf("left: %v", left)
	}
}

func TestNoCopyNoReplacement(t *testing.T) {
	store := filepath.Join(t.TempDir(), "undo")
	put(t, store, []byte("a file where the directory should be"))
	r := newUndoRig(t, store, nil)
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	r.fails("write_file", map[string]any{"path": p, "content": "new", "overwrite": true}, "could not be kept for Undo")
	r.fails("edit_file", map[string]any{"path": p, "old": "old", "new": "new"}, "Nothing was changed")
	holds(t, p, []byte("old"))
	r.ok("write_file", map[string]any{"path": p + ".new", "content": "new files need no copy"})
}

func TestAFileTooLargeToKeepIsReplacedAndSaysSo(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.bin")
	put(t, p, nil)
	if err := os.Truncate(p, files.MaxTransferBytes+1); err != nil {
		t.Fatal(err)
	}
	res, err := r.cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "write_file", Arguments: map[string]any{"path": p, "content": "small", "overwrite": true}})
	if err != nil || res.IsError {
		t.Fatalf("%v %+v", err, res)
	}
	if got := res.Content[0].(*mcp.TextContent).Text; !strings.Contains(got, "cannot be undone") {
		t.Fatalf("said %q", got)
	}
	if res.Meta[metaUndo] != nil || len(stored(t, r.undo)) != 0 {
		t.Fatal("a copy was kept")
	}
}

func TestAWriteThatFailsKeepsNothing(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	r.fails("write_file", map[string]any{"path": p, "content": "new", "overwrite": true, "revision": "1:1:1:1"}, "changed since")
	if left := stored(t, r.undo); len(left) != 0 {
		t.Fatalf("kept: %v", left)
	}
}

func TestUndoChangeIsNotListedButCanBeCalled(t *testing.T) {
	r := newUndoRig(t, "", nil)
	list, err := r.cs.ListTools(context.Background(), nil)
	if err != nil || len(list.Tools) == 0 {
		t.Fatal(err)
	}
	for _, tool := range list.Tools {
		if tool.Name == "undo_change" {
			t.Fatal("listed")
		}
	}
	if code := r.undoCode("../../etc/passwd"); code != "gone" {
		t.Fatalf("%q", code)
	}
}

func TestAnUndoRepeatedAfterALostAnswerSucceedsAndTouchesNothing(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	id := r.replace(p, []byte("new"))
	first, isErr := r.meta("undo_change", map[string]any{"id": id})
	if isErr || first[metaReplaced] == nil {
		t.Fatalf("%v", first)
	}
	put(t, p, []byte("changed afterwards"))
	// A restarted galopin, on the same folder.
	again := newUndoRig(t, r.undo, nil)
	again.roots = r.roots
	meta, isErr := again.meta("undo_change", map[string]any{"id": id})
	if isErr || fmt.Sprint(meta[metaReplaced]) != fmt.Sprint(first[metaReplaced]) {
		t.Fatalf("a repeat: %v %v", isErr, meta)
	}
	holds(t, p, []byte("changed afterwards"))
	again.srv.undo.now = func() time.Time { return time.Now().Add(undoMaxAge + time.Minute) }
	again.srv.undo.sweep("")
	if code := again.undoCode(id); code != "gone" || len(stored(t, r.undo)) != 0 {
		t.Fatalf("%q %v", code, stored(t, r.undo))
	}
}

func TestUndoSaysTheSharedFolderIsNotThere(t *testing.T) {
	r := newUndoRig(t, "", nil)
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	id := r.replace(p, []byte("new"))
	r.roots = []Root{{Path: r.dir, Write: true, Missing: true, Kind: KindFolder}}
	if code := r.undoCode(id); code != "missing" {
		t.Fatalf("%q", code)
	}
}

func TestCompletingAnEntryNeedsNoNewRoom(t *testing.T) {
	r := newUndoRig(t, "", nil)
	u := r.srv.undo
	id, err := u.keep(undoEntry{Path: "/p", Before: "1:2:3"}, []byte("old"))
	if err != nil {
		t.Fatal(err)
	}
	before, _ := os.Stat(u.meta(id))
	if err := u.commit(id, strings.Repeat("9", 80)); err != nil {
		t.Fatal(err)
	}
	after, _ := os.Stat(u.meta(id))
	if !os.SameFile(before, after) || before.Size() != after.Size() {
		t.Fatalf("written anew: %d then %d bytes", before.Size(), after.Size())
	}
	if _, body, ok := u.load(id); !ok || string(body) != "old" {
		t.Fatal("not readable")
	}
}

func TestAnEntryThatCannotBeCompletedKeepsTheBytesAndSaysNoUndo(t *testing.T) {
	r := newUndoRig(t, "", nil)
	u := r.srv.undo
	u.write = func(path string, body []byte) error {
		if bytes.Contains(body, []byte(`"after":""`)) {
			return writeInPlace(path, body)
		}
		return errors.New("no space left on device")
	}
	p := filepath.Join(r.dir, "a.txt")
	put(t, p, []byte("old"))
	res, err := r.cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "write_file", Arguments: map[string]any{"path": p, "content": "new", "overwrite": true}})
	if err != nil || res.IsError || res.Meta[metaUndo] != nil {
		t.Fatalf("%v %+v", err, res)
	}
	if got := res.Content[0].(*mcp.TextContent).Text; !strings.Contains(got, "Wrote") || !strings.Contains(got, "cannot be undone") {
		t.Fatalf("said %q", got)
	}
	holds(t, p, []byte("new"))
	if left := stored(t, r.undo); len(left) != 2 {
		t.Fatalf("kept: %v", left)
	}
	u.now = func() time.Time { return time.Now().Add(undoStale + time.Minute) }
	u.sweep("")
	if left := stored(t, r.undo); len(left) != 0 {
		t.Fatalf("left: %v", left)
	}
}
