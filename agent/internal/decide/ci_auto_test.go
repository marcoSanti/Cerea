package decide

import (
	"os"
	"path/filepath"
	"testing"

	"galopin/internal/permrules"
)

// A CI file is an edit like any other on an Auto session that runs edits; a
// write into .git stays a card, also through a link, and so does a CI file on
// Ask, on an Auto session whose map does not run edits, and under an exception.
func TestCIEditsRunOnAutoAndGitStaysACard(t *testing.T) {
	workspace := t.TempDir()
	for _, d := range []string{".git/hooks", ".github/workflows"} {
		if err := os.MkdirAll(filepath.Join(workspace, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	linked := os.Symlink(filepath.Join(workspace, ".git", "hooks", "pre-commit"), filepath.Join(workspace, ".gitlab-ci.yml")) == nil
	edit := func(p string) Request { return Request{Key: "edit", Patterns: []string{p}, Workspace: workspace} }
	p := pol()
	p.SafeDirs = nil

	ask := State{Mode: permrules.Ask}
	auto := State{Mode: permrules.Ask, Auto: true, AutoRun: AutoRunSet(map[string]string{"edit": "run"})}
	autoAsksEdits := State{Mode: permrules.Ask, Auto: true, AutoRun: AutoRunSet(map[string]string{"edit": "ask"})}
	always := State{Mode: permrules.Ask, Exceptions: []permrules.Exception{{Permission: "edit", Patterns: []string{"*"}}}}
	allow := State{Mode: permrules.Allow}

	for _, path := range []string{".github/workflows/ci.yml", "Jenkinsfile", ".circleci/config.yml"} {
		for name, tc := range map[string]struct {
			s    State
			want Verdict
		}{
			"auto": {auto, Once}, "ask": {ask, Card}, "auto, edits ask": {autoAsksEdits, Card},
			"always exception": {always, Card}, "allow": {allow, Once},
		} {
			if got := Decide(p, tc.s, edit(path)); got.Verdict != tc.want {
				t.Errorf("%s, %s: got %v/%s, want %v", path, name, got.Verdict, got.Step, tc.want)
			}
		}
	}
	for _, path := range []string{".git/config", ".git/hooks/pre-commit", ".git/modules/x/.gitlab-ci.yml"} {
		for name, s := range map[string]State{"auto": auto, "ask": ask} {
			if got := Decide(p, s, edit(path)); got.Verdict != Card {
				t.Errorf("%s, %s: got %v/%s, want a card", path, name, got.Verdict, got.Step)
			}
		}
	}
	if linked {
		if got := Decide(p, auto, edit(".gitlab-ci.yml")); got.Verdict != Card || got.Step != "git-internals" {
			t.Errorf("a CI file that links into .git: got %v/%s", got.Verdict, got.Step)
		}
	}
	// A CI file outside the project is outside access, not an edit of this one.
	outside := filepath.Join(t.TempDir(), ".gitlab-ci.yml")
	if got := Decide(p, auto, edit(outside)); got.Verdict != Card || got.Class != ClassOutside {
		t.Errorf("a CI file outside: got %v/%s class %s", got.Verdict, got.Step, got.Class)
	}
}
