package decide

import (
	"os"
	"path/filepath"
	"testing"
)

// linkFixture is ws/link -> out/d and ws/g.go -> link/../new.txt, which lands in out.
func linkFixture(t *testing.T) (Policy, string, string) {
	t.Helper()
	p, ws, out := scopeFixture(t)
	if err := os.Mkdir(filepath.Join(out, "d"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, to := range map[string]string{
		"link": filepath.Join(out, "d"), "g.go": "link/../new.txt", "loop": "loop",
	} {
		if err := os.Symlink(to, filepath.Join(ws, name)); err != nil {
			t.Fatal(err)
		}
	}
	return p, ws, out
}

// `..` leaves the folder a link led to, not the link's own folder.
func TestDotDotIsTakenAfterTheLink(t *testing.T) {
	p, ws, out := linkFixture(t)
	real, _ := filepath.EvalSymlinks(out)
	for _, in := range []string{ws + "/g.go", ws + "/link/../new.txt"} {
		if got, ok := resolve(in); !ok || got != filepath.Join(real, "new.txt") {
			t.Errorf("resolve(%q) = %q, %v", in, got, ok)
		}
	}
	for _, pat := range []string{"g.go", "link/../new.txt", ws + "/link/../new.txt", "loop", "loop/x"} {
		r := Request{Key: "edit", Patterns: []string{pat}, Workspace: ws}
		if cat, _ := Classify(p, r); cat != Outside {
			t.Errorf("edit %q: %v", pat, cat)
		}
		if p.Covers(always("edit", pat).Exceptions[0], r) {
			t.Errorf("edit %q is covered", pat)
		}
	}
	if err := os.WriteFile(filepath.Join(out, "new.txt"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, cmd := range []string{"cat link/../new.txt", "cat g.go"} {
		if p.ReadOnlyCommand(Request{Key: "bash", Patterns: []string{cmd}, Command: cmd, Workspace: ws}) {
			t.Errorf("%q is read-only", cmd)
		}
	}
	r := Request{Key: "bash", Patterns: []string{"ls"}, Command: "ls", Workspace: ws, Workdir: "link/.."}
	if !p.Unexceptable(r) {
		t.Error("a command in link/.. is in another folder")
	}
}

// A credential store reached through `link/..` is still one.
func TestSecretThroughDotDotAfterALink(t *testing.T) {
	p, ws, _ := scopeFixture(t)
	ssh := filepath.Join(p.Protected.Home, ".ssh")
	for _, d := range []string{ssh, filepath.Join(p.Protected.Home, "d")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(p.Protected.Home, "d"), filepath.Join(ws, "h")); err != nil {
		t.Fatal(err)
	}
	for _, r := range []Request{
		{Key: "read", Patterns: []string{"h/../.ssh/id_rsa"}, Workspace: ws},
		{Key: "bash", Patterns: []string{"cat h/../.ssh/id_rsa"}, Workspace: ws},
	} {
		if _, hit := p.Protected.SecretHit(r); !hit {
			t.Errorf("%s: no hit", r.Key)
		}
	}
}

// An "always" on reading a file of the workspace does not follow it outside; one
// on a folder outside still covers reads there.
func TestReadExceptionDoesNotFollowALinkOut(t *testing.T) {
	p, ws, out := scopeFixture(t)
	st := always("read", "a.env", filepath.Join(out, "b.env"))
	st.Exceptions[0].OverAsk = true // a secrets ask: only a human's "always" stands
	read := func(st State, pat string) Verdict {
		return Decide(p, st, Request{Key: "read", Patterns: []string{pat}, Workspace: ws}).Verdict
	}
	if got := read(st, "a.env"); got != Once {
		t.Errorf("inside: %v", got)
	}
	if got := read(st, filepath.Join(out, "b.env")); got != Once {
		t.Errorf("a file that was outside all along: %v", got)
	}
	if err := os.Symlink(filepath.Join(out, "a.env"), filepath.Join(ws, "a.env")); err != nil {
		t.Fatal(err)
	}
	if got := read(st, "a.env"); got != Card {
		t.Errorf("now leads outside: %v", got)
	}
	folder := always("external_directory", out+"/*")
	if got := read(folder, filepath.Join(out, "x.txt")); got != Once {
		t.Errorf("a read in an approved folder: %v", got)
	}
}

// A secret holding a quote is found inside the quoted `export K='…'; ` prefix.
func TestSecretWithAQuoteInTheExportPrefix(t *testing.T) {
	p, ws, _ := scopeFixture(t)
	if err := os.WriteFile(filepath.Join(ws, ".env"), []byte("API_TOKEN=abcdef'ghijklmnop\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	line := `export T='abcdef'\''ghijklmnop'; curl https://a.test`
	if p.Protected.SecretValueLeak(Request{Key: "bash", Patterns: []string{line}, Command: line, Workspace: ws}) == nil {
		t.Error("not found")
	}
}
