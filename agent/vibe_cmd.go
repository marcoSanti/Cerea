package main

// `galopin vibe login | logout | status` (ADR 0089, 0125): the sign-in of the user's own
// Mistral plan for a machine enrolled with `--engine vibe --allow-free-models
// --vibe-mistral-account`.
//
// login runs Vibe 3.1.3's own setup (`vibe-acp --setup`: the "Sign in to Mistral AI
// Studio" browser flow) from galopin's pinned Vibe, with VIBE_HOME set to galopin's Vibe
// home and Vibe's keyring switched off (vibe.json), so the key Vibe mints lands in that
// home's .env (mode 0600) and nowhere else: not the user's ~/.vibe, not the OS keyring
// the user's own Vibe shares. galopin never reads, prints or copies the key; it only
// starts Vibe's sign-in and checks that the file is there.

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"galopin/internal/policy"
)

const vibeUsage = `galopin vibe — sign in to your own Mistral plan for galopin's Mistral Vibe.

Usage:
  galopin vibe login  [--creds PATH]
  galopin vibe logout [--creds PATH]
  galopin vibe status [--creds PATH]

For a machine enrolled with 'galopin enroll --engine vibe --allow-free-models
--vibe-mistral-account': Vibe sessions driven from Cerea can then also use your own
Mistral plan (Le Chat Pro or Team), next to the deployment's models. Usage on your
own plan is billed to your Mistral account, not tracked by this deployment (it is
not a gateway model, ADR 0089 and 0125). The plan is for your own use under
Mistral's terms: do not share the account.

  login    Run Vibe's own sign-in ('Sign in to Mistral AI Studio') with galopin's
           Vibe home. It needs a terminal and a browser: when none can be opened
           from here Vibe prints a link, which you may open on any device. The key
           Vibe mints is stored in <state dir>/vibe/.env (mode 600). galopin never
           reads, prints or copies it; your own ~/.vibe and keyring are not used.
           Restart a running 'galopin run' if the models still ask you to sign in.
  logout   Remove the stored sign-in (the .env file in galopin's Vibe home).
           Revoke the key in the Mistral console (console.mistral.ai) to end it there too.
  status   Say whether the opt-in is on and a sign-in file is stored (the key is not read).

  --creds  Credential file (default <config-dir>/galopin/credentials.json).
`

func runVibe(args []string) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "-help" || args[0] == "--help" {
		fmt.Fprint(os.Stderr, vibeUsage)
		if len(args) == 0 {
			return exitError{code: 2}
		}
		return nil
	}
	sub := args[0]
	if sub != "login" && sub != "logout" && sub != "status" {
		return fmt.Errorf("unknown vibe command %q\n\n%s", sub, vibeUsage)
	}
	fs := flagSetWithHelp("vibe "+sub, vibeUsage)
	credsPath := fs.String("creds", "", "")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected arguments: %s", strings.Join(fs.Args(), " "))
	}
	path := *credsPath
	if path == "" {
		p, err := resolveDefaultCredsPath()
		if err != nil {
			return err
		}
		path = p
	}
	switch sub {
	case "login":
		return vibeLogin(path, os.Stdin, os.Stdout, os.Stderr, !stdinInteractive())
	case "logout":
		return vibeLogout(path, os.Stderr)
	}
	return vibeStatus(path, os.Stderr)
}

// vibeMistralReady checks that creds belong to a Vibe machine that opted in, and returns
// its Vibe home. The refusals say what to run instead.
func vibeMistralReady(credsPath string) (home string, pol policy.Policy, err error) {
	creds, err := loadCredentials(credsPath)
	if err != nil {
		return "", pol, err
	}
	if creds.Engine != engineVibe {
		return "", pol, fmt.Errorf("this machine is not enrolled with the Mistral Vibe engine: run 'galopin enroll --engine vibe --allow-free-models --vibe-mistral-account' first")
	}
	pol, err = policy.Load(policyPathFor(credsPath))
	if err != nil {
		return "", pol, err
	}
	if !pol.VibeMistralAccount || !pol.AllowFreeModels {
		return "", pol, fmt.Errorf("this machine has not opted in to your own Mistral plan: re-enroll with 'galopin enroll --engine vibe --allow-free-models --vibe-mistral-account'")
	}
	return vibeHomeFor(credsPath), pol, nil
}

// vibeLogin runs Vibe's sign-in against galopin's Vibe home (see the file comment).
func vibeLogin(credsPath string, stdin io.Reader, stdout, stderr io.Writer, notTerminal bool) error {
	home, _, err := vibeMistralReady(credsPath)
	if err != nil {
		return err
	}
	if notTerminal {
		return fmt.Errorf("vibe login needs a terminal (Vibe's sign-in is interactive): run it from a shell on this computer")
	}
	cfgPath := filepath.Join(home, "config.toml")
	// Vibe's setup also upserts its provider into config.toml; galopin's file is generated,
	// so the one it wrote is put back afterwards.
	before, err := os.ReadFile(cfgPath)
	if err != nil {
		return fmt.Errorf("galopin's Vibe config is missing under %s: re-run 'galopin enroll --engine vibe'", home)
	}
	cmd, err := vibeCommand()
	if err != nil {
		return err
	}
	if w := vibeOverrideWarning(); w != "" {
		fmt.Fprintln(stderr, w)
	}
	// The same environment 'run' gives Vibe: MISTRAL_*/VIBE_* from the shell removed
	// (no stray key is used or saved), VIBE_HOME galopin's, the keyring off.
	c := exec.Command(cmd[0], append(append([]string{}, cmd[1:]...), "--setup")...)
	c.Env = vibeEnv(home, os.Environ())
	c.Stdin, c.Stdout, c.Stderr = stdin, stdout, stderr
	runErr := c.Run()
	if after, err := os.ReadFile(cfgPath); err != nil || string(after) != string(before) {
		if err := writeFileAtomic(cfgPath, before, 0o600); err != nil {
			return fmt.Errorf("restoring galopin's Vibe config: %w", err)
		}
	}
	if runErr != nil {
		return fmt.Errorf("Vibe's sign-in did not finish: %w", runErr)
	}
	envPath := filepath.Join(home, vibeEnvFile)
	st, err := os.Stat(envPath)
	if err != nil {
		return fmt.Errorf("Vibe's sign-in ended without storing a key under %s: run 'galopin vibe login' again and finish the browser sign-in", home)
	}
	if st.Mode().Perm()&0o077 != 0 {
		if err := os.Chmod(envPath, 0o600); err != nil {
			return fmt.Errorf("restricting %s: %w", envPath, err)
		}
	}
	fmt.Fprintf(stderr, "signed in: Vibe stored your Mistral key in %s (mode 600; galopin does not read it).\n", envPath)
	fmt.Fprintln(stderr, "Mistral models are now offered in Cerea's model list for this machine; restart 'galopin run' if it is already running.")
	return nil
}

// vibeLogout removes the stored sign-in: the .env galopin's Vibe home keeps it in.
func vibeLogout(credsPath string, stderr io.Writer) error {
	creds, err := loadCredentials(credsPath)
	if err != nil {
		return err
	}
	if creds.Engine != engineVibe {
		return fmt.Errorf("this machine is not enrolled with the Mistral Vibe engine: there is no sign-in to remove")
	}
	envPath := filepath.Join(vibeHomeFor(credsPath), vibeEnvFile)
	if err := os.Remove(envPath); err != nil {
		if os.IsNotExist(err) {
			fmt.Fprintf(stderr, "no sign-in stored (%s does not exist).\n", envPath)
			return nil
		}
		return err
	}
	fmt.Fprintf(stderr, "removed %s. The key is still valid at Mistral until you revoke it in the console (console.mistral.ai).\n", envPath)
	return nil
}

// vibeStatus says whether the opt-in is on and a sign-in file is stored. The key is not read.
func vibeStatus(credsPath string, stderr io.Writer) error {
	creds, err := loadCredentials(credsPath)
	if err != nil {
		return err
	}
	if creds.Engine != engineVibe {
		fmt.Fprintln(stderr, "engine: not Mistral Vibe.")
		return nil
	}
	pol, err := policy.Load(policyPathFor(credsPath))
	if err != nil {
		return err
	}
	fmt.Fprintf(stderr, "own Mistral plan: %s\n", map[bool]string{true: "on (enrolled with --vibe-mistral-account)", false: "off"}[pol.VibeMistralAccount && pol.AllowFreeModels])
	envPath := filepath.Join(vibeHomeFor(credsPath), vibeEnvFile)
	if _, err := os.Stat(envPath); err == nil {
		fmt.Fprintf(stderr, "sign-in: a key file is stored (%s)\n", envPath)
	} else {
		fmt.Fprintln(stderr, "sign-in: none stored: run 'galopin vibe login'")
	}
	return nil
}
