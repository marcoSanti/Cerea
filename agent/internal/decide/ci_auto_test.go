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

// A write into any repository's .git is a card, whatever category the request
// falls in; reads, Plan and Allow answer as they did.
func TestAWriteIntoAnyGitDirIsACard(t *testing.T) {
	root := t.TempDir()
	workspace := filepath.Join(root, "worktree")
	main := filepath.Join(root, "main")
	for _, d := range []string{workspace, filepath.Join(main, ".git")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(root, "alias")
	linked := os.Symlink(filepath.Join(main, ".git"), link) == nil
	p := pol()
	p.SafeDirs = []string{filepath.Join(root, "safe")}
	auto := State{Mode: permrules.Ask, Auto: true, AutoRun: AutoRunSet(map[string]string{"edit": "run", "outside": "run"})}
	ask := State{Mode: permrules.Ask}
	allow := State{Mode: permrules.Allow}
	plan := State{Mode: permrules.Deny}
	req := func(key string, pats ...string) Request {
		return Request{Key: key, Patterns: pats, Workspace: workspace}
	}
	inSafe := filepath.Join(root, "safe", "repo", ".git", "config")
	cases := map[string]Request{
		"the main repository of a worktree": req("edit", filepath.Join(main, ".git", "config")),
		"a relative way out":                req("edit", "../main/.git/config"),
		"beside an outside path":            req("edit", ".git/config", "/srv/other/a.txt"),
		"a safe directory":                  req("edit", inSafe),
	}
	if linked {
		cases["a link from outside"] = req("edit", filepath.Join(link, "config"))
	}
	for name, r := range cases {
		for mode, s := range map[string]State{"auto": auto, "ask": ask} {
			got := Decide(p, s, r)
			// Ask already asks outside the project: only the verdict matters there.
			if got.Verdict != Card || mode == "auto" && got.Step != "git-internals" {
				t.Errorf("%s, %s: got %v/%s, want a card", name, mode, got.Verdict, got.Step)
			}
		}
		if got := Decide(p, allow, r); got.Verdict != Once {
			t.Errorf("%s, allow: got %v/%s", name, got.Verdict, got.Step)
		}
	}
	if got := Decide(p, plan, req("edit", inSafe)); got.Verdict != Reject || got.Step != "plan" {
		t.Errorf("plan: got %v/%s", got.Verdict, got.Step)
	}
	if got := Decide(p, auto, req("read", filepath.Join(main, ".git", "config"))); got.Verdict != Once {
		t.Errorf("a read: got %v/%s", got.Verdict, got.Step)
	}
}
