package filesconn

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const secretText = "refresh-token-of-this-computer"

// ownRig shares home with changes allowed, with galopin's state folder at
// state below it.
func ownRig(t *testing.T, home, state string) *undoRig {
	t.Helper()
	write(t, filepath.Join(state, "credentials.json"), secretText)
	write(t, filepath.Join(state, "files.json"), "{}")
	write(t, filepath.Join(home, "notes.txt"), "mine")
	r := &undoRig{rig: &rig{t: t, roots: []Root{{Path: home, Write: true, Kind: KindFolder}}}, dir: home, undo: filepath.Join(state, "undo")}
	r.srv = New(Options{
		Source:  func() []Root { return r.roots },
		UndoDir: r.undo,
		Own:     []string{state},
	})
	cs, err := r.srv.Connect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cs.Close() })
	r.cs = cs
	return r
}

func home(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

// outOfReach checks that no tool reaches anything of the folder at state.
func outOfReach(t *testing.T, r *undoRig, state string) {
	t.Helper()
	secret := filepath.Join(state, "credentials.json")
	for name, args := range map[string]map[string]any{
		"list_directory":   {"path": state},
		"directory_tree":   {"path": state},
		"search_files":     {"path": state, "pattern": "*"},
		"get_file_info":    {"path": secret},
		"read_text_file":   {"path": secret},
		"write_file":       {"path": filepath.Join(state, "policy.json"), "content": "{}"},
		"edit_file":        {"path": secret, "old": "token", "new": "x"},
		"create_directory": {"path": filepath.Join(state, "new", "deeper")},
		"move_file":        {"source": secret, "destination": filepath.Join(r.dir, "stolen")},
	} {
		r.fails(name, args, "not found")
	}
	r.fails("move_file", map[string]any{"source": filepath.Join(r.dir, "notes.txt"), "destination": filepath.Join(state, "files.json.new")}, "not found")
	if _, _, _, err := r.srv.OpenShared(secret); err == nil {
		t.Fatal("OpenShared opened it")
	}
	for _, p := range []string{"policy.json", "new", "files.json.new"} {
		if _, err := os.Lstat(filepath.Join(state, p)); err == nil {
			t.Fatalf("%s was made", p)
		}
	}
}

func TestGalopinsOwnFolderIsNeverPartOfASharedHome(t *testing.T) {
	// The shapes of macOS and Windows, where the folder has no dot name.
	for label, shape := range map[string][]string{
		"mac":     {"Library", "Application Support", "galopin"},
		"windows": {"AppData", "Roaming", "galopin"},
		"custom":  {"my-state"},
	} {
		t.Run(label, func(t *testing.T) {
			dir := home(t)
			state := filepath.Join(append([]string{dir}, shape...)...)
			r := ownRig(t, dir, state)
			outOfReach(t, r, state)

			parent := filepath.Dir(state)
			name := filepath.Base(state)
			for tool, args := range map[string]map[string]any{
				"list_directory": {"path": parent},
				"directory_tree": {"path": dir, "depth": 6},
				"search_files":   {"path": dir, "text": secretText},
				"get_file_info":  {"path": parent},
			} {
				out := r.ok(tool, args)
				if strings.Contains(out, name) || strings.Contains(out, "credentials") {
					t.Fatalf("%s shows it: %s", tool, out)
				}
			}
			if out := r.ok("search_files", map[string]any{"path": dir, "pattern": "*"}); !strings.Contains(out, "notes.txt") || strings.Contains(out, "files.json") {
				t.Fatalf("search: %s", out)
			}

			// No folder holding it moves, at any depth.
			for at := state; at != dir; at = filepath.Dir(at) {
				want := "cannot be moved"
				if at == state {
					want = "not found"
				}
				r.fails("move_file", map[string]any{"source": at, "destination": at + "-moved"}, want)
			}
		})
	}
}

func TestARootThatIsGalopinsOwnOrInsideItServesNothing(t *testing.T) {
	dir := home(t)
	state := filepath.Join(dir, "galopin")
	r := ownRig(t, dir, state)
	write(t, filepath.Join(state, "connectors", "token.json"), secretText)
	for _, root := range []string{state, filepath.Join(state, "connectors")} {
		r.roots = []Root{{Path: root, Write: true, Kind: KindFolder}}
		if out := r.ok("list_directory", nil); out != "No folders are shared." {
			t.Fatalf("%s", out)
		}
		r.fails("list_directory", map[string]any{"path": root}, "not found")
		r.fails("write_file", map[string]any{"path": filepath.Join(root, "a"), "content": "x"}, "not found")
	}
}

func TestLinksAndOtherSpellingsDoNotReachGalopinsOwn(t *testing.T) {
	dir := home(t)
	real := filepath.Join(dir, "dotfiles", "galopin")
	if err := os.MkdirAll(real, 0o700); err != nil {
		t.Fatal(err)
	}
	// The state folder is configured through a link, as a linked ~/.config is.
	linked := filepath.Join(dir, "config")
	if err := os.Symlink(filepath.Join(dir, "dotfiles"), linked); err != nil {
		t.Skip(err)
	}
	r := ownRig(t, dir, filepath.Join(linked, "galopin"))
	outOfReach(t, r, real)
	outOfReach(t, r, filepath.Join(linked, "galopin"))
	if err := os.Symlink(real, filepath.Join(dir, "shortcut")); err != nil {
		t.Fatal(err)
	}
	outOfReach(t, r, filepath.Join(dir, "shortcut"))
	if out := r.ok("list_directory", map[string]any{"path": dir}); strings.Contains(out, "shortcut") {
		t.Fatalf("the link is listed: %s", out)
	}
	if out := r.ok("list_directory", map[string]any{"path": filepath.Join(dir, "dotfiles")}); out != "(empty)" {
		t.Fatalf("listed: %s", out)
	}
	// Neither the folder holding the real one nor the link to it moves.
	r.fails("move_file", map[string]any{"source": filepath.Join(dir, "dotfiles"), "destination": filepath.Join(dir, "d2")}, "cannot be moved")
	if runtime.GOOS != "windows" {
		if err := os.Link(filepath.Join(real, "credentials.json"), filepath.Join(dir, "hard")); err == nil {
			r2 := New(Options{Source: func() []Root { return r.roots }, Own: []string{filepath.Join(real, "credentials.json")}})
			if _, _, _, err := r2.OpenShared(filepath.Join(dir, "hard")); err == nil {
				t.Fatal("opened under another name")
			}
		}
	}
}

func TestAFolderOfGalopinsThatIsNotThereYetCannotBeMade(t *testing.T) {
	dir := home(t)
	later := filepath.Join(dir, "Cerea", "profiles")
	srv := New(Options{Source: func() []Root { return []Root{{Path: dir, Write: true, Kind: KindFolder}} }, Own: []string{later}})
	if _, err := srv.resolve(filepath.Join(later, "x", "galopin", "credentials.json"), true); err == nil {
		t.Fatal("reachable")
	}
	if _, err := srv.resolve(filepath.Join(dir, "Cerea", "notes"), true); err != nil {
		t.Fatal(err)
	}
}
