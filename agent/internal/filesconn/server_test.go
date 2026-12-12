package filesconn

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type rig struct {
	t     *testing.T
	cs    *mcp.ClientSession
	roots []Root
	audit []string
}

func newRig(t *testing.T, deny []string, roots func() []Root) *rig {
	t.Helper()
	r := &rig{t: t}
	srv := New(Options{
		Source: func() []Root { return r.roots },
		Deny:   deny,
		Audit:  func(op, path string, size int, outcome string) { r.audit = append(r.audit, op+" "+outcome) },
	})
	cs, err := srv.Connect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	r.cs = cs
	return r
}

func (r *rig) call(tool string, args map[string]any) (string, bool) {
	r.t.Helper()
	res, err := r.cs.CallTool(context.Background(), &mcp.CallToolParams{Name: tool, Arguments: args})
	if err != nil {
		r.t.Fatalf("%s: %v", tool, err)
	}
	var b strings.Builder
	for _, c := range res.Content {
		if tc, ok := c.(*mcp.TextContent); ok {
			b.WriteString(tc.Text)
		}
	}
	return b.String(), res.IsError
}

func (r *rig) ok(tool string, args map[string]any) string {
	r.t.Helper()
	out, isErr := r.call(tool, args)
	if isErr {
		r.t.Fatalf("%s %v failed: %s", tool, args, out)
	}
	return out
}

func (r *rig) fails(tool string, args map[string]any, want string) {
	r.t.Helper()
	out, isErr := r.call(tool, args)
	if !isErr {
		r.t.Fatalf("%s %v should fail, said: %s", tool, args, out)
	}
	if !strings.Contains(out, want) {
		r.t.Fatalf("%s %v failed with %q, want it to mention %q", tool, args, out, want)
	}
}

func write(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func folder(t *testing.T, w bool) (string, Root) {
	t.Helper()
	d, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return d, Root{Path: d, Write: w, Kind: KindFolder}
}

func TestToolDescriptionsAreShortAndThereIsNoDelete(t *testing.T) {
	total := 0
	for _, ti := range Tools() {
		total += len(ti.Name) + len(ti.Description) + len(ti.Schema)
		if strings.Contains(strings.ToLower(ti.Name), "delete") || strings.Contains(strings.ToLower(ti.Name), "remove") {
			t.Errorf("tool %s must not exist: there is no delete", ti.Name)
		}
	}
	if len(Tools()) > 11 {
		t.Errorf("%d tools: about nine were asked for", len(Tools()))
	}
	if total > 3500 {
		t.Errorf("tool descriptions and schemas are %d characters, over 3500", total)
	}
	t.Logf("%d tools, %d characters (names, descriptions, schemas)", len(Tools()), total)
}

func TestListAndTreeAndInfo(t *testing.T) {
	dir, root := folder(t, false)
	write(t, filepath.Join(dir, "a.txt"), "hello\nworld\n")
	write(t, filepath.Join(dir, "sub", "b.md"), "# b\n")
	r := newRig(t, nil, nil)
	r.roots = []Root{root}

	out := r.ok("list_directory", nil)
	if !strings.Contains(out, dir) || !strings.Contains(out, "read-only") {
		t.Errorf("folder list = %q", out)
	}
	out = r.ok("list_directory", map[string]any{"path": dir})
	if !strings.Contains(out, "[dir]  sub/") || !strings.Contains(out, "[file] a.txt  (12 B)") {
		t.Errorf("list_directory = %q", out)
	}
	out = r.ok("directory_tree", map[string]any{"path": dir, "depth": 3})
	if !strings.Contains(out, "sub/\n  b.md") {
		t.Errorf("directory_tree = %q", out)
	}
	out = r.ok("get_file_info", map[string]any{"path": filepath.Join(dir, "a.txt")})
	if !strings.Contains(out, "type: file") || !strings.Contains(out, "revision:") || !strings.Contains(out, "read-only") {
		t.Errorf("get_file_info = %q", out)
	}
	r.fails("list_directory", map[string]any{"path": "relative/path"}, "absolute")
	r.fails("list_directory", map[string]any{"path": t.TempDir()}, "not inside a shared folder")
	r.fails("list_directory", map[string]any{"path": filepath.Join(dir, "..", "x")}, "not inside")
}

func TestDotNamesAreInvisible(t *testing.T) {
	dir, root := folder(t, true)
	write(t, filepath.Join(dir, "visible.txt"), "ok needle")
	write(t, filepath.Join(dir, ".hidden.txt"), "secret needle")
	write(t, filepath.Join(dir, ".priv", "inner.txt"), "secret needle")
	write(t, filepath.Join(dir, "docs", ".git-notes", "n.txt"), "secret needle")
	write(t, filepath.Join(dir, "docs", "readme.txt"), "ok needle")
	r := newRig(t, nil, nil)
	r.roots = []Root{root}

	for _, tool := range []string{"list_directory", "directory_tree"} {
		out := r.ok(tool, map[string]any{"path": dir})
		if strings.Contains(out, ".hidden") || strings.Contains(out, ".priv") || strings.Contains(out, ".git-notes") && tool == "list_directory" {
			t.Errorf("%s shows a dot name: %q", tool, out)
		}
	}
	if out := r.ok("directory_tree", map[string]any{"path": dir, "depth": 6}); strings.Contains(out, ".git-notes") || strings.Contains(out, "n.txt") {
		t.Errorf("directory_tree went into a dot folder: %q", out)
	}
	out := r.ok("search_files", map[string]any{"path": dir, "text": "needle"})
	if strings.Contains(out, "secret") || strings.Contains(out, ".hidden") || strings.Contains(out, ".priv") || !strings.Contains(out, "visible.txt") {
		t.Errorf("search_files = %q", out)
	}
	out = r.ok("search_files", map[string]any{"path": dir, "pattern": "*.txt"})
	if strings.Contains(out, ".hidden") || strings.Contains(out, "inner.txt") || strings.Contains(out, "n.txt") {
		t.Errorf("search by name found a dot file: %q", out)
	}
	for _, p := range []string{".hidden.txt", ".priv/inner.txt", ".priv", "docs/.git-notes/n.txt"} {
		abs := filepath.Join(dir, filepath.FromSlash(p))
		r.fails("read_text_file", map[string]any{"path": abs}, "not found")
		r.fails("get_file_info", map[string]any{"path": abs}, "not found")
		r.fails("list_directory", map[string]any{"path": abs}, "not found")
	}
	// Writing a dot name, or into a dot folder, is refused even where changes are allowed.
	r.fails("write_file", map[string]any{"path": filepath.Join(dir, ".new"), "content": "x"}, "not found")
	r.fails("write_file", map[string]any{"path": filepath.Join(dir, ".priv", "new.txt"), "content": "x"}, "not found")
	r.fails("create_directory", map[string]any{"path": filepath.Join(dir, ".d")}, "not found")
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, "visible.txt"), "destination": filepath.Join(dir, ".moved")}, "not found")
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, ".hidden.txt"), "destination": filepath.Join(dir, "shown.txt")}, "not found")
	r.fails("edit_file", map[string]any{"path": filepath.Join(dir, ".hidden.txt"), "old": "secret", "new": "x"}, "not found")
	if b, _ := os.ReadFile(filepath.Join(dir, ".hidden.txt")); string(b) != "secret needle" {
		t.Errorf("the hidden file was changed: %q", b)
	}
}

func TestDotNamesThroughSymlinks(t *testing.T) {
	dir, root := folder(t, true)
	write(t, filepath.Join(dir, ".priv", "inner.txt"), "secret")
	write(t, filepath.Join(dir, ".dotfile"), "secret")
	write(t, filepath.Join(dir, "plain.txt"), "plain")
	write(t, filepath.Join(dir, "real", "x.txt"), "real")
	outside := t.TempDir()
	write(t, filepath.Join(outside, "out.txt"), "outside")
	for name, target := range map[string]string{
		"to-dotfile": ".dotfile",        // a plain name for a dot file
		"to-dotdir":  ".priv",           // a plain name for a dot folder
		"to-inner":   ".priv/inner.txt", // a plain name for a file in a dot folder
		"to-outside": outside,
		"to-plain":   "plain.txt", // fine
		"to-real":    "real",      // fine
	} {
		if err := os.Symlink(target, filepath.Join(dir, name)); err != nil {
			t.Skip("no symlinks here:", err)
		}
	}
	r := newRig(t, nil, nil)
	r.roots = []Root{root}

	list := r.ok("list_directory", map[string]any{"path": dir})
	for _, bad := range []string{"to-dotfile", "to-dotdir", "to-inner", "to-outside"} {
		if strings.Contains(list, bad) {
			t.Errorf("listing shows %s, which leads to a dot name or out of the folder:\n%s", bad, list)
		}
	}
	for _, good := range []string{"to-plain", "to-real"} {
		if !strings.Contains(list, good) {
			t.Errorf("listing lacks %s:\n%s", good, list)
		}
	}
	for _, bad := range []string{"to-dotfile", "to-inner", "to-dotdir/inner.txt", "to-dotdir"} {
		abs := filepath.Join(dir, filepath.FromSlash(bad))
		r.fails("read_text_file", map[string]any{"path": abs}, "not found")
		r.fails("get_file_info", map[string]any{"path": abs}, "not found")
		r.fails("write_file", map[string]any{"path": abs, "content": "x", "overwrite": true}, "not found")
	}
	r.fails("read_text_file", map[string]any{"path": filepath.Join(dir, "to-outside", "out.txt")}, "leaves the shared folder")
	if out := r.ok("read_text_file", map[string]any{"path": filepath.Join(dir, "to-plain")}); !strings.Contains(out, "plain") {
		t.Errorf("a symlink to a plain file reads: %q", out)
	}
	if out := r.ok("read_text_file", map[string]any{"path": filepath.Join(dir, "to-real", "x.txt")}); !strings.Contains(out, "real") {
		t.Errorf("a path through a symlink to a plain folder reads: %q", out)
	}
	if out := r.ok("search_files", map[string]any{"path": dir, "text": "secret"}); out != "No matches." {
		t.Errorf("search found %q", out)
	}
	// A new name under a symlinked folder that leads into a dot folder is refused too.
	write(t, filepath.Join(dir, "real", ".keep"), "")
	if err := os.Symlink(filepath.Join(dir, ".priv"), filepath.Join(dir, "real", "link-in")); err == nil {
		r.fails("write_file", map[string]any{"path": filepath.Join(dir, "real", "link-in", "new.txt"), "content": "x"}, "not found")
		if _, err := os.Stat(filepath.Join(dir, ".priv", "new.txt")); err == nil {
			t.Error("a file was written into the dot folder through a symlink")
		}
	}
}

func TestDenyListApplies(t *testing.T) {
	dir, root := folder(t, true)
	write(t, filepath.Join(dir, "key.pem"), "PRIVATE")
	write(t, filepath.Join(dir, "notes.txt"), "notes")
	if err := os.Symlink("key.pem", filepath.Join(dir, "innocent.txt")); err != nil {
		t.Skip("no symlinks here:", err)
	}
	r := newRig(t, []string{"*.pem"}, nil)
	r.roots = []Root{root}
	list := r.ok("list_directory", map[string]any{"path": dir})
	if strings.Contains(list, "key.pem") || strings.Contains(list, "innocent.txt") || !strings.Contains(list, "notes.txt") {
		t.Errorf("listing = %q", list)
	}
	r.fails("read_text_file", map[string]any{"path": filepath.Join(dir, "key.pem")}, "policy")
	r.fails("read_text_file", map[string]any{"path": filepath.Join(dir, "innocent.txt")}, "policy")
	r.fails("write_file", map[string]any{"path": filepath.Join(dir, "other.pem"), "content": "x"}, "policy")
	r.fails("write_file", map[string]any{"path": filepath.Join(dir, "innocent.txt"), "content": "x", "overwrite": true}, "policy")
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, "notes.txt"), "destination": filepath.Join(dir, "n.pem")}, "policy")
	if out := r.ok("search_files", map[string]any{"path": dir, "text": "PRIVATE"}); out != "No matches." {
		t.Errorf("search = %q", out)
	}
}

func TestWritesNeedAFolderThatAllowsChanges(t *testing.T) {
	dir, root := folder(t, false)
	write(t, filepath.Join(dir, "a.txt"), "one")
	wdir, wroot := folder(t, true)
	r := newRig(t, nil, nil)
	r.roots = []Root{root, wroot}

	r.fails("write_file", map[string]any{"path": filepath.Join(dir, "new.txt"), "content": "x"}, "does not allow changes")
	r.fails("write_file", map[string]any{"path": filepath.Join(dir, "a.txt"), "content": "x", "overwrite": true}, "does not allow changes")
	r.fails("edit_file", map[string]any{"path": filepath.Join(dir, "a.txt"), "old": "one", "new": "two"}, "does not allow changes")
	r.fails("create_directory", map[string]any{"path": filepath.Join(dir, "d")}, "does not allow changes")
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, "a.txt"), "destination": filepath.Join(dir, "b.txt")}, "does not allow changes")
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, "a.txt"), "destination": filepath.Join(wdir, "b.txt")}, "does not allow changes")
	if b, _ := os.ReadFile(filepath.Join(dir, "a.txt")); string(b) != "one" {
		t.Errorf("the read-only folder was changed: %q", b)
	}
	// The same calls work in the folder that allows changes.
	r.ok("write_file", map[string]any{"path": filepath.Join(wdir, "new.txt"), "content": "x"})
	r.ok("create_directory", map[string]any{"path": filepath.Join(wdir, "d", "e")})
	if fi, err := os.Stat(filepath.Join(wdir, "d", "e")); err != nil || !fi.IsDir() {
		t.Errorf("create_directory made nothing: %v", err)
	}
	if len(r.audit) == 0 || !strings.Contains(strings.Join(r.audit, ","), "write_file ok") {
		t.Errorf("writes are audited: %v", r.audit)
	}
}

func TestWorkspacesAreReadOnly(t *testing.T) {
	dir, _ := folder(t, false)
	write(t, filepath.Join(dir, "a.txt"), "one")
	r := newRig(t, nil, nil)
	r.roots = Roots(Config{}, []string{dir})
	if r.roots[0].Kind != KindWorkspace || r.roots[0].Write {
		t.Fatalf("roots = %+v", r.roots)
	}
	if out := r.ok("list_directory", nil); !strings.Contains(out, "workspace, read-only") {
		t.Errorf("list = %q", out)
	}
	r.ok("read_text_file", map[string]any{"path": filepath.Join(dir, "a.txt")})
	r.fails("write_file", map[string]any{"path": filepath.Join(dir, "b.txt"), "content": "x"}, "does not allow changes")
	// A shared folder that is also a workspace stays the shared folder (and keeps its flag).
	roots := Roots(Config{Folders: []Folder{{Path: dir, Write: true}}}, []string{dir})
	if len(roots) != 1 || roots[0].Kind != KindFolder || !roots[0].Write {
		t.Errorf("roots = %+v", roots)
	}
}

func TestWriteNeverReplacesByAccident(t *testing.T) {
	dir, root := folder(t, true)
	p := filepath.Join(dir, "a.txt")
	write(t, p, "original")
	r := newRig(t, nil, nil)
	r.roots = []Root{root}

	r.fails("write_file", map[string]any{"path": p, "content": "new"}, "overwrite=true")
	if b, _ := os.ReadFile(p); string(b) != "original" {
		t.Fatalf("a write replaced a file without overwrite: %q", b)
	}
	// A stale revision is a conflict, not a replacement.
	r.fails("write_file", map[string]any{"path": p, "content": "new", "overwrite": true, "revision": "0:0:1:1"}, "changed")
	if b, _ := os.ReadFile(p); string(b) != "original" {
		t.Fatalf("a stale revision replaced the file: %q", b)
	}
	r.ok("write_file", map[string]any{"path": p, "content": "new", "overwrite": true})
	if b, _ := os.ReadFile(p); string(b) != "new" {
		t.Errorf("overwrite did not write: %q", b)
	}
	// The directory must exist, and a file is not a directory.
	r.fails("write_file", map[string]any{"path": filepath.Join(dir, "nodir", "x.txt"), "content": "x"}, "")
	r.fails("write_file", map[string]any{"path": dir, "content": "x", "overwrite": true}, "")

	// move_file never replaces an existing target, file or folder.
	write(t, filepath.Join(dir, "src.txt"), "src")
	write(t, filepath.Join(dir, "dst.txt"), "dst")
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, "src.txt"), "destination": filepath.Join(dir, "dst.txt")}, "never replaces")
	if b, _ := os.ReadFile(filepath.Join(dir, "dst.txt")); string(b) != "dst" {
		t.Errorf("a move replaced its target: %q", b)
	}
	if _, err := os.Stat(filepath.Join(dir, "src.txt")); err != nil {
		t.Errorf("a refused move lost its source: %v", err)
	}
	r.ok("create_directory", map[string]any{"path": filepath.Join(dir, "box")})
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, "src.txt"), "destination": filepath.Join(dir, "box")}, "never replaces")
	r.ok("move_file", map[string]any{"source": filepath.Join(dir, "src.txt"), "destination": filepath.Join(dir, "box", "moved.txt")})
	if b, _ := os.ReadFile(filepath.Join(dir, "box", "moved.txt")); string(b) != "src" {
		t.Errorf("the move did not land: %q", b)
	}
	r.ok("move_file", map[string]any{"source": filepath.Join(dir, "box"), "destination": filepath.Join(dir, "box2")})
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, "box2"), "destination": filepath.Join(dir, "box2", "in")}, "")
	// A move stays in one shared folder.
	d2, root2 := folder(t, true)
	r.roots = []Root{root, root2}
	r.fails("move_file", map[string]any{"source": p, "destination": filepath.Join(d2, "a.txt")}, "one shared folder")
}

func TestEditFile(t *testing.T) {
	dir, root := folder(t, true)
	p := filepath.Join(dir, "a.txt")
	write(t, p, "one two two three")
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	r.fails("edit_file", map[string]any{"path": p, "old": "two", "new": "2"}, "2 times")
	r.fails("edit_file", map[string]any{"path": p, "old": "four", "new": "4"}, "not found")
	r.ok("edit_file", map[string]any{"path": p, "old": "one", "new": "1"})
	r.ok("edit_file", map[string]any{"path": p, "old": "two", "new": "2", "replace_all": true})
	if b, _ := os.ReadFile(p); string(b) != "1 2 2 three" {
		t.Errorf("file = %q", b)
	}
}

func TestReadTextFileRanges(t *testing.T) {
	dir, root := folder(t, false)
	var b strings.Builder
	for i := 1; i <= 10; i++ {
		b.WriteString("line " + string(rune('0'+i%10)) + "\n")
	}
	p := filepath.Join(dir, "l.txt")
	write(t, p, b.String())
	write(t, filepath.Join(dir, "bin.dat"), "a\x00b")
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	if out := r.ok("read_text_file", map[string]any{"path": p, "head": 2}); !strings.HasPrefix(out, "line 1\nline 2\n[lines 1-2") {
		t.Errorf("head = %q", out)
	}
	if out := r.ok("read_text_file", map[string]any{"path": p, "tail": 2}); !strings.HasPrefix(out, "line 9\nline 0\n[lines 9-10") {
		t.Errorf("tail = %q", out)
	}
	if out := r.ok("read_text_file", map[string]any{"path": p, "offset": 3, "limit": 2}); !strings.HasPrefix(out, "line 3\nline 4\n[lines 3-4; more follows") {
		t.Errorf("range = %q", out)
	}
	if out := r.ok("read_text_file", map[string]any{"path": p}); !strings.Contains(out, "[lines 1-10;") || strings.Contains(out, "more follows") {
		t.Errorf("whole = %q", out)
	}
	r.fails("read_text_file", map[string]any{"path": p, "head": 1, "tail": 1}, "not both")
	r.fails("read_text_file", map[string]any{"path": filepath.Join(dir, "bin.dat")}, "not a text file")
	r.fails("read_text_file", map[string]any{"path": dir}, "not a file")
}

func TestSearchFiles(t *testing.T) {
	dir, root := folder(t, false)
	write(t, filepath.Join(dir, "a", "Report.DOCX"), "x")
	write(t, filepath.Join(dir, "a", "b", "notes.txt"), "first\nThe Needle is here\n")
	write(t, filepath.Join(dir, "c.txt"), "nothing")
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	if out := r.ok("search_files", map[string]any{"path": dir, "pattern": "*.docx"}); !strings.Contains(out, "Report.DOCX") || strings.Contains(out, "txt") {
		t.Errorf("by name = %q", out)
	}
	if out := r.ok("search_files", map[string]any{"path": dir, "text": "needle"}); !strings.Contains(out, "notes.txt:2: The Needle is here") || strings.Contains(out, "c.txt") {
		t.Errorf("by text = %q", out)
	}
	if out := r.ok("search_files", map[string]any{"path": dir, "pattern": "*.txt", "text": "nothing"}); !strings.Contains(out, "c.txt:1") {
		t.Errorf("both = %q", out)
	}
	r.fails("search_files", map[string]any{"path": dir}, "pattern")
	r.fails("search_files", map[string]any{"path": dir, "pattern": "[x"}, "not valid")
}

func TestReadDocumentAndImage(t *testing.T) {
	dir, root := folder(t, false)
	write(t, filepath.Join(dir, "r.docx"), "PK-fake-docx")
	write(t, filepath.Join(dir, "p.png"), "\x89PNG-fake")
	write(t, filepath.Join(dir, "t.txt"), "text")
	big := filepath.Join(dir, "big.pdf")
	f, _ := os.Create(big)
	_ = f.Truncate(MaxDocumentBytes + 1)
	_ = f.Close()
	r := newRig(t, nil, nil)
	r.roots = []Root{root}

	res, err := r.cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "read_document", Arguments: map[string]any{"path": filepath.Join(dir, "r.docx")}})
	if err != nil || res.IsError || len(res.Content) != 1 {
		t.Fatalf("read_document: %v %+v", err, res)
	}
	er, ok := res.Content[0].(*mcp.EmbeddedResource)
	if !ok {
		t.Fatalf("content = %T, want an embedded resource", res.Content[0])
	}
	if !strings.HasPrefix(er.Resource.URI, "file://") || !strings.HasSuffix(er.Resource.URI, "/r.docx") ||
		er.Resource.MIMEType != "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || string(er.Resource.Blob) != "PK-fake-docx" {
		t.Errorf("resource = %+v", er.Resource)
	}
	r.fails("read_document", map[string]any{"path": big}, "up to")
	r.fails("read_document", map[string]any{"path": filepath.Join(dir, "t.txt")}, "read_text_file")

	res, err = r.cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "read_image", Arguments: map[string]any{"path": filepath.Join(dir, "p.png")}})
	if err != nil || res.IsError {
		t.Fatalf("read_image: %v %+v", err, res)
	}
	img, ok := res.Content[0].(*mcp.ImageContent)
	if !ok || img.MIMEType != "image/png" || string(img.Data) != "\x89PNG-fake" {
		t.Errorf("image = %+v", res.Content[0])
	}
	r.fails("read_image", map[string]any{"path": filepath.Join(dir, "t.txt")}, "read_image reads")
}

func TestMissingFolderIsSkippedNotFatal(t *testing.T) {
	dir, root := folder(t, true)
	write(t, filepath.Join(dir, "a.txt"), "hi")
	gone := filepath.Join(t.TempDir(), "unplugged")
	cfg := Config{Folders: []Folder{{Path: gone, Write: true}, {Path: dir}}}
	roots := Roots(cfg, nil)
	_ = root
	if !roots[0].Missing || roots[1].Missing {
		t.Fatalf("roots = %+v", roots)
	}
	r := newRig(t, nil, nil)
	r.roots = roots
	if out := r.ok("list_directory", nil); !strings.Contains(out, gone+"  (not found)") || !strings.Contains(out, dir) {
		t.Errorf("list = %q", out)
	}
	r.fails("list_directory", map[string]any{"path": gone}, "was not found")
	r.fails("write_file", map[string]any{"path": filepath.Join(gone, "x.txt"), "content": "x"}, "was not found")
	r.ok("list_directory", map[string]any{"path": dir})
}

func TestFolderListIsReadOnEveryCall(t *testing.T) {
	dir, root := folder(t, false)
	write(t, filepath.Join(dir, "a.txt"), "hi")
	r := newRig(t, nil, nil)
	r.roots = nil
	if out := r.ok("list_directory", nil); out != "No folders are shared." {
		t.Errorf("no folders: %q", out)
	}
	r.roots = []Root{root}
	r.ok("list_directory", map[string]any{"path": dir})
	root.Write = true
	r.roots = []Root{root}
	r.ok("write_file", map[string]any{"path": filepath.Join(dir, "b.txt"), "content": "x"})
}

func TestMoreRootsLongestWins(t *testing.T) {
	dir, root := folder(t, false)
	sub := filepath.Join(dir, "sub")
	write(t, filepath.Join(sub, "a.txt"), "x")
	r := newRig(t, nil, nil)
	r.roots = []Root{root, {Path: sub, Write: true, Kind: KindFolder}}
	r.ok("write_file", map[string]any{"path": filepath.Join(sub, "new.txt"), "content": "x"})
	r.fails("write_file", map[string]any{"path": filepath.Join(dir, "new.txt"), "content": "x"}, "does not allow changes")
}
