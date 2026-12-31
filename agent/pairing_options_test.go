package main

// ADR 0180 decisions 12 to 14: what pairing turns on, which old options it refuses or
// ignores, when a project's own setup loads, and which paths keep the built-in secret list.

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"galopin/internal/backend"
	"galopin/internal/files"
	"galopin/internal/permrules"
	"galopin/internal/policy"
)

func TestPairingRefusesTheOptionsThatTurnedSomethingOff(t *testing.T) {
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"--no-terminal"}, "galopin policy set --no-terminal"},
		{[]string{"--allow-terminal=false"}, "galopin policy set --no-terminal"},
		{[]string{"--no-command-shell"}, "galopin policy set --no-command-shell"},
		{[]string{"--allow-command-shell=false"}, "galopin policy set --no-command-shell"},
		{[]string{"--no-agent-tools"}, "galopin policy set --no-agent-tools"},
		{[]string{"--no-background-subagents"}, "galopin policy set --no-background-subagents"},
		{[]string{"--allow-background-subagents=false"}, "galopin policy set --no-background-subagents"},
		{[]string{"--no-vibe-search"}, "galopin policy set --no-vibe-search"},
		{[]string{"--max-terminals", "3"}, "galopin policy set --max-terminals 3"},
		{[]string{"--max-terminals", "0"}, "galopin policy set --no-terminal"},
		{[]string{"--allow-project-config=false"}, "there is no way to turn it off"},
	} {
		creds := filepath.Join(t.TempDir(), "credentials.json")
		// No server to sign in to: the refusal comes before anything is done.
		err := runEnroll(enrollArgs("http://127.0.0.1:1", creds, c.args...))
		if err == nil || !strings.Contains(err.Error(), c.want) || !strings.Contains(err.Error(), "Nothing was done") {
			t.Errorf("%v: err = %v, want a refusal naming %q", c.args, err, c.want)
		}
		if entries, _ := os.ReadDir(filepath.Dir(creds)); len(entries) != 0 {
			t.Errorf("%v: something was written: %v", c.args, entries)
		}
	}
}

func TestPairingIgnoresTheOptionsThatOnlyOpenedSomething(t *testing.T) {
	srv := fakeEnrollServer(t)
	for _, args := range [][]string{
		{"--allow-terminal"}, {"--allow-command-shell"}, {"--allow-background-subagents"},
		{"--allow-project-config"}, {"--no-default-file-deny"}, {"--max-terminals", "8"},
		{"--max-terminals", "20"}, {"--no-vibe-search=false"}, {"--no-terminal=false"},
	} {
		creds := filepath.Join(t.TempDir(), "credentials.json")
		out := captureStderr(t, func() {
			if err := runEnroll(enrollArgs(srv.URL, creds, args...)); err != nil {
				t.Fatalf("%v: %v", args, err)
			}
		})
		name, _, _ := strings.Cut(args[0], "=")
		if !strings.Contains(out, name+" does nothing any more") {
			t.Errorf("%v: no note:\n%s", args, out)
		}
		if p := loadPol(t, creds); p.EffectiveMaxTerminals() != 8 || len(p.ModelFileDeny()) != len(policy.DefaultFileDeny) {
			t.Errorf("%v: policy = %+v", args, p)
		}
	}
}

// offPolicy is a policy.json as an older galopin wrote it with everything turned off.
const offPolicy = `{"permission":{},"workspaceRoots":[],"terminal":"denied","maxTerminals":3,"commandShell":"denied",` +
	`"agentTools":"denied","backgroundSubagents":"denied","projectConfig":"denied","noVibeSearch":true,` +
	`"allowEngineProviders":%s}`

func writeOffPolicy(t *testing.T, dir, own string) {
	t.Helper()
	body := strings.Replace(offPolicy, "%s", own, 1)
	if err := os.WriteFile(filepath.Join(dir, policyFileName), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

// An upgrade turns nothing on that was off; a project's own setup is the exception, unless
// the computer keeps opencode's own providers.
func TestUpgradeLeavesOptionsOffAndLoadsProjectSetup(t *testing.T) {
	for own, loads := range map[string]bool{"false": true, "true": false} {
		dir := t.TempDir()
		writeOffPolicy(t, dir, own)
		p, err := loadMachinePolicy(dir, &credentials{})
		if err != nil {
			t.Fatal(err)
		}
		if p.TerminalAllowed() || p.CommandShellAllowed() || p.AgentToolsAllowed() || p.BackgroundSubagentsAllowed() ||
			p.EffectiveMaxTerminals() != 3 || !p.NoVibeSearch {
			t.Errorf("own %s: an upgrade turned something on: %+v", own, p)
		}
		if p.ProjectConfigAllowed() != loads {
			t.Errorf("own %s: project setup loaded = %v, want %v", own, p.ProjectConfigAllowed(), loads)
		}
	}
	// An unreadable policy.json stops `run`: nothing is loaded from it.
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, policyFileName), []byte(`{`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadMachinePolicy(dir, &credentials{}); err == nil {
		t.Error("an unreadable policy.json was accepted")
	}
}

func TestPairingAgainTurnsThingsOnAndSaysSo(t *testing.T) {
	srv := fakeEnrollServer(t)
	creds := filepath.Join(t.TempDir(), "credentials.json")
	writeOffPolicy(t, filepath.Dir(creds), "true")
	out := captureStderr(t, func() {
		if err := runEnroll(enrollArgs(srv.URL, creds, "--allow-opencode-provider")); err != nil {
			t.Fatal(err)
		}
	})
	p, err := loadMachinePolicy(filepath.Dir(creds), &credentials{})
	if err != nil {
		t.Fatal(err)
	}
	if !p.TerminalAllowed() || p.EffectiveMaxTerminals() != 8 || !p.CommandShellAllowed() || !p.AgentToolsAllowed() ||
		!p.BackgroundSubagentsAllowed() || p.PairingRules != policy.CurrentPairingRules {
		t.Errorf("after pairing again: %+v", p)
	}
	if !p.ProjectConfigAllowed() || !p.UnpinnedProject {
		t.Errorf("a project's setup must load beside opencode's own providers now: %+v", p)
	}
	// Cerea's Upgrade button was off because the terminal and the shell were: it stays off.
	if p.RemoteUpgradeAllowed() {
		t.Error("pairing again turned the Upgrade button on")
	}
	for _, want := range []string{
		"terminals were off on this computer and are now on",
		"shell in slash commands was off",
		"agent tools were off",
		"background subagents were off",
		"a project's own opencode setup was not loaded",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("pairing did not say %q:\n%s", want, out)
		}
	}
	// Nothing to say the second time.
	out = captureStderr(t, func() {
		if err := runEnroll(enrollArgs(srv.URL, creds, "--allow-opencode-provider")); err != nil {
			t.Fatal(err)
		}
	})
	if strings.Contains(out, "now on") {
		t.Errorf("said something was turned on again:\n%s", out)
	}
}

// Forced to the gateway, a config without an allowlist still loads nothing from a project,
// also on a current pairing; with own providers kept and a current pairing it loads.
func TestCurrentPairingProjectRules(t *testing.T) {
	path := filepath.Join(t.TempDir(), "opencode.json")
	if err := os.WriteFile(path, []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	for own, want := range map[bool]bool{false: false, true: true} {
		pol := freshEnrollPolicy()
		pol.AllowEngineProviders = &own
		applyProjectRules(&pol, "")
		ignoreUnpinnedProjectConfig(&pol, path, t.Logf)
		if pol.ProjectConfigAllowed() != want {
			t.Errorf("own providers %v: loaded = %v, want %v", own, pol.ProjectConfigAllowed(), want)
		}
	}
}

// secretsMachine is a computer whose old policy.json dropped the built-in list, with the
// owner's own list hiding *.secret.
func secretsPolicy(t *testing.T) policy.Policy {
	t.Helper()
	path := filepath.Join(t.TempDir(), "policy.json")
	if err := os.WriteFile(path, []byte(`{"noDefaultFileDeny":true,"fileDeny":["*.secret"],"commandShell":"allowed"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	p, err := policy.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

var secretsFixture = []string{"server.pem", "id_rsa.pdf", "notes.secret", "plain.txt"}

func writeSecretsFixture(t *testing.T, dir string) {
	t.Helper()
	for _, name := range secretsFixture {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

// The browser shows the built-in list's files and hides the owner's; a shared folder, which
// a chat reads, refuses both.
func TestSecretListInTheBrowserAndInSharedFolders(t *testing.T) {
	mc, wsID := filesMachine(t, secretsPolicy(t))
	w, _ := mc.workspaces.Get(wsID)
	writeSecretsFixture(t, w.Path)
	mc.filesBuiltin(t.TempDir(), nil)
	for name, c := range map[string]struct{ user, model bool }{
		"server.pem": {true, false}, "id_rsa.pdf": {true, false}, "notes.secret": {false, false}, "plain.txt": {true, true},
	} {
		_, operr := mc.Handle(context.Background(), "files.read", json.RawMessage(`{"workspaceId":"`+wsID+`","path":"`+name+`"}`))
		if (operr == nil) != c.user {
			t.Errorf("the browser reading %s: %+v, want allowed=%v", name, operr, c.user)
		}
		f, _, _, err := mc.sharedFiles.OpenShared(filepath.Join(w.Path, name))
		if f != nil {
			_ = f.Close()
		}
		if (err == nil) != c.model {
			t.Errorf("a shared folder reading %s: %v, want allowed=%v", name, err, c.model)
		}
	}
}

func TestSecretListInSlashCommandFiles(t *testing.T) {
	back := &commandingBackend{}
	mc := newTestMachine(t, back)
	mc.pol = secretsPolicy(t)
	mc.files, mc.modelFiles = files.New(mc.pol.EffectiveFileDeny()), files.New(mc.pol.ModelFileDeny())
	trackTestSession(t, mc, "s1")
	shell := false
	for ref, allowed := range map[string]bool{
		"server.pem": false, "id_rsa": false, ".env": false, ".env.example": true, "notes.secret": false, "plain.txt": true,
	} {
		back.commands = []backend.Command{{Name: "ref", Source: backend.SourceCommand, Shell: &shell, FileRefs: []string{ref}}}
		_, operr := mc.Handle(context.Background(), "session.command", json.RawMessage(`{"sessionId":"s1","name":"ref"}`))
		if (operr == nil) != allowed {
			t.Errorf("@%s: %+v, want allowed=%v", ref, operr, allowed)
		}
	}
}

// A file the agent sends to be read keeps the built-in list; the same file may be shown to
// the user.
func TestSecretListForSentAndShownFiles(t *testing.T) {
	r := newGwRig(t, permrules.Allow, nil)
	pol := secretsPolicy(t)
	r.mc.pol, r.mc.files, r.mc.modelFiles = pol, files.New(pol.EffectiveFileDeny()), files.New(pol.ModelFileDeny())
	writeSecretsFixture(t, r.root)
	r.refused("extract_document", map[string]any{"path": "id_rsa.pdf"}, "protected")
	if len(r.gw.seen) != 0 {
		t.Fatal("a file on the built-in list reached the gateway")
	}
	r.ok("show_user", map[string]any{"path": "id_rsa.pdf"})
	r.ok("show_user", map[string]any{"path": "server.pem"})
	r.refused("show_user", map[string]any{"path": "notes.secret"}, "protected")
}
