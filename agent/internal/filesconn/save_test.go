package filesconn

import (
	"bytes"
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// every byte value, so a text round trip anywhere would show.
func binary(n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(i * 7 % 256)
	}
	return b
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

func (r *rig) meta(tool string, args map[string]any) (mcp.Meta, bool) {
	r.t.Helper()
	res, err := r.cs.CallTool(context.Background(), &mcp.CallToolParams{Name: tool, Arguments: args})
	if err != nil {
		r.t.Fatalf("%s: %v", tool, err)
	}
	return res.Meta, res.IsError
}

func revisionNow(t *testing.T, r *rig, path string) string {
	t.Helper()
	info := r.ok("get_file_info", map[string]any{"path": path})
	for _, line := range strings.Split(info, "\n") {
		if rest, ok := strings.CutPrefix(line, "revision: "); ok {
			return rest
		}
	}
	t.Fatalf("no revision in %q", info)
	return ""
}

func TestWriteFileSavesBytesFromBase64(t *testing.T) {
	dir, root := folder(t, true)
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	p := filepath.Join(dir, "a.docx")
	// Larger than the 1 MiB text writes used to be held to.
	body := binary(3 << 20)
	r.ok("write_file", map[string]any{"path": p, "content": b64(body), "encoding": "base64"})
	if got, _ := os.ReadFile(p); !bytes.Equal(got, body) {
		t.Fatalf("%d bytes on disk, not the %d sent", len(got), len(body))
	}
	// Replacing it follows the same rules as text.
	next := binary(100)
	r.fails("write_file", map[string]any{"path": p, "content": b64(next), "encoding": "base64"}, "overwrite=true")
	r.ok("write_file", map[string]any{"path": p, "content": b64(next), "encoding": "base64", "overwrite": true})
	if got, _ := os.ReadFile(p); !bytes.Equal(got, next) {
		t.Fatal("not replaced")
	}
}

func TestWriteFileRefusesBadInputAndWritesNothing(t *testing.T) {
	dir, root := folder(t, true)
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	p := filepath.Join(dir, "a.bin")
	for _, bad := range []string{"not base64!", "QUJD=", "QUJDRA", "QR=="} {
		r.fails("write_file", map[string]any{"path": p, "content": bad, "encoding": "base64"}, "not valid base64")
	}
	r.fails("write_file", map[string]any{"path": p, "content": "x", "encoding": "latin1"}, "utf-8 or base64")
	big := b64(make([]byte, MaxDocumentBytes+1))
	r.fails("write_file", map[string]any{"path": p, "content": big, "encoding": "base64"}, "saved up to")
	r.fails("write_file", map[string]any{"path": p, "content": strings.Repeat("y", MaxDocumentBytes+1)}, "saved up to")
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatalf("something was written: %v", err)
	}
	r.ok("write_file", map[string]any{"path": p, "content": b64(make([]byte, MaxDocumentBytes)), "encoding": "base64"})
}

func TestWriteFileKeepsItsRulesForBinary(t *testing.T) {
	dir, root := folder(t, true)
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	p := filepath.Join(dir, "a.png")
	if err := os.WriteFile(p, binary(50), 0o644); err != nil {
		t.Fatal(err)
	}
	rev := revisionNow(t, r, p)
	if err := os.WriteFile(p, binary(60), 0o644); err != nil {
		t.Fatal(err)
	}
	r.fails("write_file", map[string]any{"path": p, "content": b64(binary(5)), "encoding": "base64", "overwrite": true, "revision": rev}, "changed since it was read")
	if got, _ := os.ReadFile(p); !bytes.Equal(got, binary(60)) {
		t.Fatal("the changed file was touched")
	}

	ro, roRoot := folder(t, false)
	r.roots = []Root{roRoot}
	r.fails("write_file", map[string]any{"path": filepath.Join(ro, "a.png"), "content": "AAAA", "encoding": "base64"}, "does not allow changes")
}

func TestReadersAndWritersSayWhichFileAndRevision(t *testing.T) {
	dir, root := folder(t, true)
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	txt := filepath.Join(dir, "a.txt")
	doc := filepath.Join(dir, "a.docx")
	img := filepath.Join(dir, "a.png")
	write(t, txt, "one\ntwo\n")
	write(t, doc, "PK fake")
	write(t, img, "PNG fake")

	check := func(tool, path string, args map[string]any) {
		t.Helper()
		meta, isErr := r.meta(tool, args)
		file, _ := meta[metaFile].(map[string]any)
		if isErr || file["path"] != path || file["revision"] != revisionNow(t, r, path) {
			t.Errorf("%s: meta = %v (error %v), want %s at %s", tool, meta, isErr, path, revisionNow(t, r, path))
		}
	}
	// A path spelled with a detour is answered as resolved.
	check("read_text_file", txt, map[string]any{"path": dir + "/./a.txt", "head": 1})
	check("read_document", doc, map[string]any{"path": doc})
	check("read_image", img, map[string]any{"path": img})
	check("write_file", txt, map[string]any{"path": txt, "content": "three\n", "overwrite": true})
	check("edit_file", txt, map[string]any{"path": txt, "old": "three", "new": "four"})

	moved := filepath.Join(dir, "b.txt")
	meta, isErr := r.meta("move_file", map[string]any{"source": txt, "destination": moved})
	m, _ := meta[metaMoved].(map[string]any)
	if isErr || m["from"] != txt || m["to"] != moved {
		t.Errorf("move meta = %v", meta)
	}
	// A call that reads no content says nothing, and neither does a failed one.
	for _, c := range []struct {
		tool string
		args map[string]any
	}{
		{"get_file_info", map[string]any{"path": moved}},
		{"list_directory", map[string]any{"path": dir}},
		{"write_file", map[string]any{"path": moved, "content": "x"}},
	} {
		if meta, _ := r.meta(c.tool, c.args); meta[metaFile] != nil {
			t.Errorf("%s: meta = %v, want none", c.tool, meta)
		}
	}
}

func TestEditFileSaysWhichRevisionItStartedFrom(t *testing.T) {
	dir, root := folder(t, true)
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	p := filepath.Join(dir, "a.txt")
	write(t, p, "one\n")
	before := revisionNow(t, r, p)
	meta, isErr := r.meta("edit_file", map[string]any{"path": p, "old": "one", "new": "three"})
	file, _ := meta[metaFile].(map[string]any)
	if isErr || file["previous"] != before || file["revision"] != revisionNow(t, r, p) {
		t.Fatalf("meta = %v, want previous %s", meta, before)
	}
}

func TestWriteFileNamesTheRealPathOfALinkedFolder(t *testing.T) {
	dir, root := folder(t, true)
	// The shared folder is itself reached through a link, as /tmp is on macOS.
	shared := filepath.Join(t.TempDir(), "shared")
	if err := os.Symlink(dir, shared); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	root.Path = shared
	r := newRig(t, nil, nil)
	r.roots = []Root{root}
	if err := os.MkdirAll(filepath.Join(shared, "Real", "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("Real", filepath.Join(shared, "link")); err != nil {
		t.Fatal(err)
	}
	real := filepath.Join(shared, "Real", "sub", "a.txt")
	linked := filepath.Join(shared, "link", "sub", "a.txt")
	write(t, real, "one\n")

	r.fails("write_file", map[string]any{"path": linked, "content": "two\n", "overwrite": true}, "write to "+real+" instead")
	if got, _ := os.ReadFile(real); string(got) != "one\n" {
		t.Fatalf("written: %q", got)
	}
	// What a read through the link says is the real path too, so both spellings share one record.
	meta, _ := r.meta("read_text_file", map[string]any{"path": linked})
	if file, _ := meta[metaFile].(map[string]any); file["path"] != real {
		t.Errorf("read meta = %v, want %s", meta, real)
	}
	meta, _ = r.meta("move_file", map[string]any{"source": linked, "destination": filepath.Join(shared, "link", "b.txt")})
	m, _ := meta[metaMoved].(map[string]any)
	if m["from"] != real || m["to"] != filepath.Join(shared, "Real", "b.txt") {
		t.Errorf("move meta = %v", meta)
	}
	// With the revision it was read at, a new file, or the real path: written as before.
	r.ok("write_file", map[string]any{"path": linked, "content": "new\n"})
	r.ok("write_file", map[string]any{"path": linked, "content": "newer\n", "overwrite": true, "revision": revisionNow(t, r, real)})
	r.ok("write_file", map[string]any{"path": real, "content": "last\n", "overwrite": true})
}
