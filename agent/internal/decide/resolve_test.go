package decide

import (
	"os"
	"path/filepath"
	"testing"

	"galopin/internal/permrules"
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

// A safe or plan folder covers what really lies in it, not what a link there leads to.
func TestSafeFoldersFollowLinks(t *testing.T) {
	p, ws, out := linkFixture(t)
	safe, plans := t.TempDir(), t.TempDir()
	p.SafeDirs, p.PlanDirs = []string{safe}, []string{plans}
	for _, dir := range []string{safe, plans} {
		for name, to := range map[string]string{"link": filepath.Join(out, "d"), "g": "link/../new.txt", "loop": "loop"} {
			if err := os.Symlink(to, filepath.Join(dir, name)); err != nil {
				t.Fatal(err)
			}
		}
	}
	verdict := func(mode permrules.Action, key, pat string) Verdict {
		return Decide(p, State{Mode: mode}, Request{Key: key, Patterns: []string{pat}, Workspace: ws}).Verdict
	}
	for _, dir := range []string{safe, plans} {
		for _, name := range []string{"link/x", "link/../x", "g", "loop"} {
			for _, key := range []string{"edit", "external_directory"} {
				if got := verdict(permrules.Ask, key, filepath.Join(dir, "a")+"/../"+name); got != Card {
					t.Errorf("ask %s %s: %v", key, name, got)
				}
				if got := verdict(permrules.Deny, key, dir+"/"+name); got != Reject {
					t.Errorf("plan %s %s: %v", key, name, got)
				}
			}
		}
		if got := verdict(permrules.Deny, "external_directory", dir+"/new/*"); got != Once {
			t.Errorf("plan, a folder really inside: %v", got)
		}
	}
	if got := verdict(permrules.Ask, "external_directory", safe+"/*"); got != Once {
		t.Errorf("ask, the safe folder: %v", got)
	}
}

// Plan writes plan files only, wherever the path is said to be.
func TestPlanFilesStayInThePlansFolder(t *testing.T) {
	p, ws, _ := linkFixture(t)
	for pat, want := range map[string]Verdict{
		".opencode/plans/a.md":             Once,
		ws + "/.opencode/plans/sub/a.md":   Once,
		".opencode/plans/../../README.md":  Reject,
		".opencode/plans/a.go":             Reject,
		ws + "/.opencode/plans/../../a.md": Reject,
	} {
		got := Decide(p, State{Mode: permrules.Deny}, Request{Key: "edit", Patterns: []string{pat}, Workspace: ws})
		if got.Verdict != want {
			t.Errorf("%s: %v (%s)", pat, got.Verdict, got.Step)
		}
	}
}

// A plans folder that is itself a link does not widen what Plan may write.
func TestLinkedPlansFolderIsNotOne(t *testing.T) {
	p, ws, _ := linkFixture(t)
	if err := os.Mkdir(filepath.Join(ws, ".opencode"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("..", filepath.Join(ws, ".opencode", "plans")); err != nil {
		t.Fatal(err)
	}
	r := Request{Key: "edit", Patterns: []string{".opencode/plans/AGENTS.md"}, Workspace: ws}
	if got := Decide(p, State{Mode: permrules.Deny}, r); got.Verdict != Reject {
		t.Errorf("%v (%s)", got.Verdict, got.Step)
	}
}

// A glob is looked up where `..` really leads.
func TestSecretGlobAfterALink(t *testing.T) {
	home, ws := t.TempDir(), t.TempDir()
	for _, d := range []string{".ssh", "d"} {
		if err := os.Mkdir(filepath.Join(home, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(home, ".ssh", "id_rsa"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(home, "d"), filepath.Join(ws, "h")); err != nil {
		t.Fatal(err)
	}
	pr := NewProtected(home, filepath.Join(home, ".config", "galopin"))
	for _, c := range []string{"cat h/../.ssh/id_*", "cd h && cat ../.ssh/id_*", "cat h/../.ss?/id_rsa", "cat h*/../.ssh/id_rsa"} {
		if _, hit := pr.SecretHit(Request{Key: "bash", Patterns: []string{c}, Command: c, Workspace: ws}); !hit {
			t.Errorf("%s: not seen", c)
		}
	}
}
