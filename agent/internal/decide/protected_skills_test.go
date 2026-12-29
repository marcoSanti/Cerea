package decide

import (
	"os"
	"path/filepath"
	"testing"

	"galopin/internal/permrules"
)

// skillsRig is a home with a Vibe folder, a skill with a bundled file, a key
// and links that try to get out of the skills folder.
func skillsRig(t *testing.T) (Policy, string, string) {
	t.Helper()
	t.Setenv("VIBE_HOME", "")
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home, ws := filepath.Join(root, "home"), filepath.Join(root, "ws")
	for _, f := range []string{".vibe/.env", ".vibe/config.toml", ".vibe/skills/a/SKILL.md", ".vibe/skills/a/.env",
		".claude/skills/a/SKILL.md", ".ssh/id_rsa"} {
		writeFile(t, filepath.Join(home, f))
	}
	for link, to := range map[string]string{
		".vibe/skills/envlink": "../.env",
		".vibe/skills/up":      "..",
		".vibe/skills/keys":    "../../.ssh",
		".vibe/skills/logs":    "../logs",
	} {
		symlink(t, to, filepath.Join(home, link))
	}
	writeFile(t, filepath.Join(home, ".vibe", "logs", "x"))
	writeFile(t, filepath.Join(ws, "a.go"))
	return Policy{Protected: NewProtected(home, filepath.Join(home, ".config", "galopin"))}, home, ws
}

func writeFile(t *testing.T, p string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func symlink(t *testing.T, to, at string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(at), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(to, at); err != nil {
		t.Skip("no symlinks:", err)
	}
}

func TestVibeSkillsCanBeReadAndNothingElse(t *testing.T) {
	p, home, ws := skillsRig(t)
	v := filepath.Join(home, ".vibe")
	for _, tc := range []struct {
		name, key, pattern string
		open               bool
	}{
		{"a bundled file", "read", v + "/skills/a/SKILL.md", true},
		{"the tilde spelling", "read", "~/.vibe/skills/a/SKILL.md", true},
		// only the plain read of a file: a folder can be searched into a link
		{"the folder", "read", v + "/skills", false},
		{"a skill's folder (an ACP search rooted there)", "read", v + "/skills/a", false},
		{"a file not there yet", "read", v + "/skills/a/none", false},
		{"a glob pattern", "read", v + "/skills/a/*.md", false},
		{"opencode glob", "glob", v + "/skills/a/SKILL.md", false},
		{"opencode grep", "grep", v + "/skills/a/SKILL.md", false},
		{"opencode list", "list", v + "/skills/a", false},
		{"opencode lsp", "lsp", v + "/skills/a/SKILL.md", false},
		{"the directory ask", "external_directory", v + "/skills/a/*", false},
		{"an edit", "edit", v + "/skills/a/SKILL.md", false},
		{"an edit of a new file", "edit", v + "/skills/a/new", false},
		{"an unknown key", "acp_other", v + "/skills/a/SKILL.md", false},
		{"the skill tool", "skill", v + "/skills/a/SKILL.md", false},
		{"the key", "read", v + "/.env", false},
		{"the config", "read", v + "/config.toml", false},
		{"the whole folder", "read", v, false},
		{"a name that starts like the folder", "read", v + "/skills-old/x", false},
		{"dot dot", "read", v + "/skills/../.env", false},
		{"dot dot to the config", "read", v + "/skills/../config.toml", false},
		{"dot dot after a link", "read", v + "/skills/logs/../config.toml", false},
		{"braces", "read", v + "/skills/{..,a}/config.toml", false},
		{"a link to the key", "read", v + "/skills/envlink", false},
		{"a link to the folder above", "read", v + "/skills/up/config.toml", false},
	} {
		r := Request{Key: tc.key, Patterns: []string{tc.pattern}, Workspace: ws}
		if _, own := p.Protected.OwnHit(r); own == tc.open {
			t.Errorf("%s: own hit = %v", tc.name, own)
		}
		// the credential check is lifted with it (.env is left to the name rule)
		if _, secret := p.Protected.SecretHit(r); secret == tc.open {
			t.Errorf("%s: secret hit = %v", tc.name, secret)
		}
	}
	// a link from the skills folder into a credential store is still one
	r := Request{Key: "read", Patterns: []string{v + "/skills/keys/id_rsa"}, Workspace: ws}
	if _, hit := p.Protected.SecretHit(r); !hit {
		t.Error("a link to ~/.ssh is no longer a secrets ask")
	}
	// the .env name rule still applies inside the folder
	r.Patterns = []string{v + "/skills/a/.env"}
	if _, sensitive := Classify(p, r); !sensitive || ClassOf(p, r) != ClassSecrets {
		t.Error("a .env in a skill is not sensitive")
	}
}

func TestVibeSkillsVerdicts(t *testing.T) {
	p, home, ws := skillsRig(t)
	read := func(dir string) Request {
		return Request{Key: "read", Patterns: []string{filepath.Join(home, dir, "skills", "a", "SKILL.md")}, Workspace: ws}
	}
	edit := read(".vibe")
	edit.Key = "edit"
	for name, s := range map[string]State{
		"plan":  {Mode: permrules.Deny},
		"ask":   {Mode: permrules.Ask},
		"auto":  autoAll(),
		"allow": {Mode: permrules.Allow},
	} {
		got, want := Decide(p, s, read(".vibe")), Decide(p, s, read(".claude"))
		if got.Verdict != want.Verdict || got.Step != want.Step || got.Class != want.Class {
			t.Errorf("%s: read = %+v, want %+v", name, got, want)
		}
		if got := Decide(p, s, edit); got.Verdict != Reject || got.Step != "floor" {
			t.Errorf("%s: edit = %+v, want the floor", name, got)
		}
	}
}

func TestVibeSkillsCommandsAndSendingStayRefused(t *testing.T) {
	p, home, ws := skillsRig(t)
	symlink(t, filepath.Join(home, ".vibe", "skills", "a"), filepath.Join(ws, "linked"))
	for _, cmd := range []string{"cat ~/.vibe/skills/a/SKILL.md", "cat $HOME/.vibe/skills/a/SKILL.md", "ls " + home + "/.vibe/skills"} {
		r := Request{Key: "bash", Patterns: []string{cmd}, Command: cmd, Workspace: ws}
		if got := Decide(p, State{Mode: permrules.Allow}, r); got.Verdict != Reject || got.Step != "floor" {
			t.Errorf("%q = %+v, want the floor", cmd, got)
		}
	}
	// a workspace that holds the Vibe folder: commands are judged as before, and
	// no file in it is sent off the computer
	for _, cmd := range []string{"cat .vibe/skills/a/SKILL.md", "git show HEAD:.vibe/skills/a/SKILL.md"} {
		if p.ReadOnlyCommand(Request{Key: "bash", Patterns: []string{cmd}, Command: cmd, Workspace: home}) {
			t.Errorf("%q is stamped read-only", cmd)
		}
	}
	if (&roCheck{p: p, home: home, ws: home, cwd: home}).objectPathOK(".vibe/skills/a/SKILL.md") {
		t.Error("a committed skill file passes as a plain object")
	}
	for _, f := range []string{filepath.Join(home, ".vibe", "skills", "a", "SKILL.md"), filepath.Join(ws, "linked", "SKILL.md")} {
		if _, secret := p.Protected.SecretFile(home, f); !secret {
			t.Errorf("%s can be sent off the computer", f)
		}
	}
}

func TestVibeSkillsFolderLinks(t *testing.T) {
	t.Setenv("VIBE_HOME", "")
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	read := func(pr Protected, p string) bool {
		_, hit := pr.OwnHit(Request{Key: "read", Patterns: []string{p}, Workspace: "/work"})
		return !hit
	}

	// a skills folder that links into a dotfiles repository
	home := filepath.Join(root, "a")
	writeFile(t, filepath.Join(root, "dotfiles", "skills", "s"))
	symlink(t, filepath.Join(root, "dotfiles", "skills"), filepath.Join(home, ".vibe", "skills"))
	pr := NewProtected(home, "/state")
	if !read(pr, filepath.Join(home, ".vibe", "skills", "s")) {
		t.Error("a linked skills folder is not readable")
	}

	// a Vibe folder that is itself a link
	home = filepath.Join(root, "b")
	writeFile(t, filepath.Join(root, "dotfiles", "vibe", "skills", "s"))
	writeFile(t, filepath.Join(root, "dotfiles", "vibe", "config.toml"))
	symlink(t, filepath.Join(root, "dotfiles", "vibe"), filepath.Join(home, ".vibe"))
	pr = NewProtected(home, "/state")
	for _, d := range []string{filepath.Join(home, ".vibe"), filepath.Join(root, "dotfiles", "vibe")} {
		if !read(pr, filepath.Join(d, "skills", "s")) || read(pr, filepath.Join(d, "config.toml")) {
			t.Errorf("linked Vibe folder, through %s", d)
		}
	}

	// a skills folder that links to the Vibe folder opens nothing
	home = filepath.Join(root, "c")
	writeFile(t, filepath.Join(home, ".vibe", "config.toml"))
	symlink(t, ".", filepath.Join(home, ".vibe", "skills"))
	pr = NewProtected(home, "/state")
	if read(pr, filepath.Join(home, ".vibe", "skills", "config.toml")) {
		t.Error("skills -> the Vibe folder opened the config")
	}
}

func TestVibeHomeFromTheEnvironment(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home, custom, creds, state := filepath.Join(root, "u"), filepath.Join(root, "vibe"), filepath.Join(root, "creds"), filepath.Join(root, "state")
	for _, d := range []string{filepath.Join(home, ".vibe"), custom, creds, filepath.Join(state, "vibe")} {
		writeFile(t, filepath.Join(d, "skills", "s"))
	}
	writeFile(t, filepath.Join(custom, ".env"))
	open := func(pr Protected, p string) bool {
		_, hit := pr.OwnHit(Request{Key: "read", Patterns: []string{p}, Workspace: "/work"})
		return !hit
	}
	t.Setenv("VIBE_HOME", custom)
	pr := NewProtected(home, state, creds)
	if !open(pr, custom+"/skills/s") || !open(pr, home+"/.vibe/skills/s") || open(pr, custom+"/.env") {
		t.Error("VIBE_HOME")
	}
	if open(pr, creds+"/skills/s") {
		t.Error("galopin's own Vibe home is readable")
	}
	// VIBE_HOME is galopin's own home, or inside its state: no exception
	for _, own := range []string{creds, filepath.Join(state, "vibe")} {
		t.Setenv("VIBE_HOME", own)
		if open(NewProtected(home, state, creds), own+"/skills/s") {
			t.Error(own, "is readable")
		}
	}
	// a literal ~ is the home directory, as for the skill paths Vibe is given
	t.Setenv("VIBE_HOME", "~/v")
	writeFile(t, filepath.Join(home, "v", "config.toml"))
	writeFile(t, filepath.Join(home, "v", "skills", "s"))
	pr = NewProtected(home, state)
	if open(pr, home+"/v/config.toml") || !open(pr, home+"/v/skills/s") {
		t.Error("VIBE_HOME=~/v")
	}
}

func TestVibeSkillsFoldsCaseAsTheRest(t *testing.T) {
	t.Setenv("VIBE_HOME", "")
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	home := filepath.Join(root, "u")
	f := filepath.Join(home, ".Vibe", "Skills", "s")
	writeFile(t, f)
	pr := NewProtected(home, "/state")
	pr.fold = true
	if _, hit := pr.OwnHit(Request{Key: "read", Patterns: []string{f}, Workspace: "/w"}); hit {
		t.Error("another spelling of the folder is refused on a folding filesystem")
	}
	if _, hit := pr.OwnHit(Request{Key: "edit", Patterns: []string{f}, Workspace: "/w"}); !hit {
		t.Error("an edit under another spelling passes")
	}
}
