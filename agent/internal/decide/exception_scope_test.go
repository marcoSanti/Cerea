package decide

import (
	"os"
	"path/filepath"
	"testing"

	"galopin/internal/permrules"
)

func scopeFixture(t *testing.T) (Policy, string, string) {
	t.Helper()
	root := t.TempDir()
	ws, out := filepath.Join(root, "ws"), filepath.Join(root, "out")
	for _, d := range []string{filepath.Join(ws, "sub"), out} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return Policy{Protected: NewProtected(filepath.Join(root, "home"), filepath.Join(root, "state"))}, ws, out
}

func always(key string, patterns ...string) State {
	return State{Mode: permrules.Ask, Exceptions: []permrules.Exception{{ID: "e", Permission: key, Patterns: patterns}}}
}

// An "always" on a command is for the session's own folder, however that is written.
func TestCommandExceptionIsForTheSessionsFolder(t *testing.T) {
	p, ws, out := scopeFixture(t)
	if err := os.Symlink(ws, filepath.Join(out, "same")); err != nil {
		t.Fatal(err)
	}
	st := always("bash", "go test ./...")
	for dir, want := range map[string]Verdict{
		"": Once, ws: Once, ws + "/": Once, ".": Once, ws + "/sub/..": Once, filepath.Join(out, "same"): Once,
		out: Card, "sub": Card, "..": Card,
	} {
		r := Request{Key: "bash", Patterns: []string{"go test ./..."}, Command: "go test ./...", Workspace: ws, Workdir: dir}
		if got := Decide(p, st, r); got.Verdict != want {
			t.Errorf("workdir %q: %v (%s), want %v", dir, got.Verdict, got.Step, want)
		}
	}
}

// An "always" on an edit is not one on a file that now leads outside, nor on a delete or a move.
func TestEditExceptionDoesNotReachOutsideOrRemove(t *testing.T) {
	p, ws, out := scopeFixture(t)
	st := always("edit", "a.go", "gone.go", "*")
	edit := func(file string, removes bool) Verdict {
		return Decide(p, st, Request{Key: "edit", Patterns: []string{file}, Workspace: ws, Removes: removes}).Verdict
	}
	if got := edit("a.go", false); got != Once {
		t.Errorf("an edit inside: %v", got)
	}
	if got := edit("a.go", true); got != Card {
		t.Errorf("a delete or move: %v", got)
	}
	if err := os.WriteFile(filepath.Join(out, "a.go"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for file, target := range map[string]string{"a.go": filepath.Join(out, "a.go"), "gone.go": "../out/not-there"} {
		if err := os.Symlink(target, filepath.Join(ws, file)); err != nil {
			t.Fatal(err)
		}
		if got := edit(file, false); got != Card {
			t.Errorf("%s now links outside: %v", file, got)
		}
	}
}

// A line approved whole is covered as it is, under the same plainness as any other.
func TestExactCompoundLineIsCovered(t *testing.T) {
	p, ws, _ := scopeFixture(t)
	bash := func(st State, line string) Verdict {
		return Decide(p, st, Request{Key: "bash", Patterns: []string{line}, Command: line, Workspace: ws}).Verdict
	}
	for _, line := range []string{
		"cd sub && go test ./...", "go test ./... | tail -5", "go test ./... 2>&1", "go vet ./...\ngo test ./...", "go  test  ./...",
	} {
		if got := bash(always("bash", line), line); got != Once {
			t.Errorf("%q: %v", line, got)
		}
		if got := bash(always("bash", line), line+" "+"-v"); got != Card {
			t.Errorf("%q with more: %v", line, got)
		}
	}
	// what is not a plain line stays a card, and a credential path stays its own class
	for _, line := range []string{
		"go test ./... > log", "export A='1'; go test ./...", "go test $(pwd)", "go test ./... &",
		"cd sub && cat ~/.ssh/id_rsa",
	} {
		if got := bash(always("bash", line), line); got != Card {
			t.Errorf("%q: %v", line, got)
		}
	}
}

// A call's environment goes in front of the line, where no read-only rule or
// exception takes it, whatever the variable.
func TestEnvironmentLineIsNeverPlain(t *testing.T) {
	p, ws, _ := scopeFixture(t)
	line := "export CI='1'; ls"
	r := Request{Key: "bash", Patterns: []string{line}, Command: line, Workspace: ws}
	if p.ReadOnlyCommand(r) {
		t.Error("read-only")
	}
	if got := Decide(p, always("bash", "ls", line), r); got.Verdict != Card {
		t.Errorf("%v (%s)", got.Verdict, got.Step)
	}
	line = "export F='~/.ssh/id_rsa'; cat \"$F\""
	if c := ClassOf(p, Request{Key: "bash", Patterns: []string{line}, Command: line, Workspace: ws}); c != ClassSecrets {
		t.Errorf("class %q", c)
	}
}
