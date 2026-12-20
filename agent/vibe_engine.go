package main

// Mistral Vibe as a supported engine: galopin runs `vibe-acp` through its ACP
// backend with a Vibe home it writes, never the user's ~/.vibe.
//
//	<state dir>/vibe/                 VIBE_HOME of the supervised vibe-acp
//	  config.toml                     galopin's provider, the gateway's models,
//	                                  telemetry off, the tool-permission floor
//	  logs/session/                   Vibe's own session store (galopin's, not shared)
//	  trusted_folders.toml            Vibe's own, left empty: no repository is trusted
//
// Everything Vibe reads that could change what it does (its config, its trust
// list, its API key) is galopin's; a repository's own .vibe/ is never loaded
// because no folder is trusted (see vibeFloorTOML).

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"galopin/internal/backend"
	"galopin/internal/policy"
)

const (
	engineVibe = "vibe"

	// backendVibe is run's internal backend kind for a Vibe machine.
	backendVibe = "vibe"
)

// Vibe's manifest is engines/vibe.json (C314): its modes (ask asks before every effectful
// tool call; accept-edits skips asks for file edits, auto-approve for everything,
// smart-approve by its own classifier's judgement, so those three are hidden), its strip
// list, its pin and its wiring live there. The Vibe-private code stays here: the trust
// list, the effort record, the AGENTS.md hand-over and the config.toml readers.
var (
	vibeManifest       = manifestEngine("vibe")
	vibeModeAsk        = vibeManifest.Modes.Safe
	vibeHiddenModes    = vibeManifest.Modes.Hidden
	vibeEnvOverride    = vibeManifest.Binary.OverrideEnv
	vibeInstallDirName = vibeManifest.Binary.InstallDir
	vibeProviderName   = vibeManifest.Wiring.ProviderID
	vibeMinContext     = vibeManifest.MinContext
	vibeEfforts        = []string{"low", "medium", "high"}
)

// vibeAskUserTool is the config key of galopin's ask_user MCP tool (Vibe 3.1.3 reads the
// tool's name under its server's, joined with an underscore).
const vibeAskUserTool = "galopin_ask_user"

// vibeHomeFor is the supervised vibe-acp's VIBE_HOME, beside the credentials.
func vibeHomeFor(credsPath string) string { return vibeManifest.homeFor(credsPath) }

// vibeMistralModel is one of Vibe's own built-in Mistral models, added to galopin's Vibe
// config when the machine kept the engine's own providers (policy.AllowEngineProviders,
// `enroll --allow-opencode-provider`). The fields, display names included, are Vibe
// 3.1.3's own defaults for them (vibe/core/config/vibe_schema.py DEFAULT_MODELS) without
// prices: nothing here tracks their cost. Vibe's other built-in provider, llamacpp, has
// no default model and is not added. They sit under the
// provider "mistral", not galopin's, so they are never stamped as gateway models
// (ADR 0125): the deployment neither bills nor tracks them (ADR 0089).
type vibeMistralModel struct {
	Name      string // the Mistral API model name
	Alias     string // the id Vibe (and Cerea) selects it by
	Display   string
	Context   int
	Threshold int // auto_compact_threshold, 0 for Vibe's default for the window
	Levels    []string
}

// vibeMistralProvider is the provider the models above are reached through. Vibe 3.1.3
// resolves its key (MISTRAL_API_KEY) from the process environment, else the .env in its
// VIBE_HOME (loaded into the environment only when the variable is empty there), else the
// OS keyring (service ai.mistral.vibe). The user signs in with Vibe itself: galopin has no
// login. The keyring needs nothing from galopin; vibeKeepAccountEnv carries the other two,
// because the supervised Vibe's VIBE_HOME is galopin's, not the user's.
const vibeMistralProvider = "mistral"

// vibeMistralKeyVar is the variable Vibe stores the key under.
const vibeMistralKeyVar = "MISTRAL_API_KEY"

var vibeMistralModels = []vibeMistralModel{
	{Name: "mistral-large-4-0", Alias: "mistral-large-4-0", Display: "Mistral Large 4", Context: 1048576, Threshold: 400000, Levels: []string{"low", "medium", "high"}},
	{Name: "mistral-vibe-cli-latest", Alias: "mistral-medium-3.5", Display: "Mistral Medium 3.5", Context: 262144, Levels: []string{"off", "high"}},
}

// vibeEnvFile is Vibe's key file in a Vibe home (vibe/core/paths GLOBAL_ENV_FILE).
const vibeEnvFile = ".env"

// withVibeMistral is the template tweak that keeps Vibe's own Mistral provider and models.
// A Mistral model whose alias a gateway model already has is left out: Vibe refuses
// duplicate aliases, and the gateway's own model wins.
func withVibeMistral(on bool) func(*engineTemplateData) {
	return func(d *engineTemplateData) {
		if !on {
			return
		}
		taken := map[string]bool{}
		for _, id := range d.ModelIDs {
			taken[id] = true
		}
		d.OwnProviders = true
		d.AllowedIDs = append([]string(nil), d.ModelIDs...)
		d.MistralModels = nil
		for _, m := range vibeMistralModels {
			if taken[m.Alias] {
				continue
			}
			d.MistralModels = append(d.MistralModels, m)
			d.AllowedIDs = append(d.AllowedIDs, m.Alias)
		}
	}
}

// vibeModel is one entry of the generated models list.
type vibeModel struct {
	ID      string
	Display string
	Context int
	Images  bool
	// Reasoning is the gateway's "reasoning" feature: the model takes a thinking effort.
	Reasoning bool
}

// vibeEfforts (above) are the levels a reasoning model offers Cerea, the same three
// opencode's variants have. The models carry no thinking_levels in the config: a model
// whose levels are listed and include off gets reasoning_effort "none" sent for off
// (checked against Vibe 3.1.3), while one without the list sends nothing for off, which
// is what no choice means here (as for opencode).

// vibeEffortDefault is the Vibe thinking level that stands for "the model's default".
const vibeEffortDefault = "off"

// vibeEffortsFile is galopin's record, in the Vibe home, of which models offer which
// efforts (Vibe reports levels for the model a session is on only).
const vibeEffortsFile = "galopin-efforts.json"

// vibeModels turns the gateway catalogue into Vibe's models (chat models only, sorted
// by id so the file is stable; a window under Vibe's floor is raised to it, because Vibe
// refuses to open a session on a smaller one).
func vibeModels(models []gatewayModel) []vibeModel {
	var out []vibeModel
	for _, m := range vibeManifest.engineModels(models) {
		out = append(out, vibeModel{ID: m.ID, Display: m.Display, Context: m.Context, Images: m.Images, Reasoning: m.Reasoning})
	}
	return out
}

// tomlString quotes s as a TOML basic string.
func tomlString(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch {
		case r == '"':
			b.WriteString(`\"`)
		case r == '\\':
			b.WriteString(`\\`)
		case r == '\n':
			b.WriteString(`\n`)
		case r == '\r':
			b.WriteString(`\r`)
		case r == '\t':
			b.WriteString(`\t`)
		case r < 0x20 || r == 0x7f:
			fmt.Fprintf(&b, `\u%04X`, r)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}

func tomlStrings(ss []string) string {
	q := make([]string, len(ss))
	for i, s := range ss {
		q[i] = tomlString(s)
	}
	return "[" + strings.Join(q, ", ") + "]"
}

// vibeConfigTOML renders galopin's config.toml for the proxy at shimAddr. The proxy
// secret rides as an Authorization header (no key variable: Vibe asks for none), so
// the one file, in galopin's own directory, is all Vibe needs and nothing secret is
// in its environment (a command Vibe runs inherits that).
func vibeConfigTOML(shimAddr, secret string, models []vibeModel) string {
	em := make([]engineModel, len(models))
	for i, m := range models {
		em[i] = engineModel{ID: m.ID, Display: m.Display, Context: m.Context, Images: m.Images}
	}
	b, err := vibeManifest.renderFile(vibeManifest.fileFor("config.toml"), vibeManifest.templateData(shimAddr, secret, em, false))
	if err != nil {
		panic(err) // the embedded template is checked by tests
	}
	return string(b)
}

// writeVibeEngineConfig writes (or rewrites) the supervised Vibe's home under home from
// the credentials' proxy and the discovered models; engineProviders (the machine's
// policy.AllowEngineProviders) keeps Vibe's own Mistral provider and models. It writes
// config.toml and galopin's own records only. trusted_folders.toml is written
// empty only when absent: Vibe's own file, which must never list a folder (galopin
// does not answer trust prompts, and rewrites nothing it did not write).
func writeVibeEngineConfig(home string, creds *credentials, models []gatewayModel) error {
	return writeVibeEngineConfigWith(home, creds, models, false)
}

// writeVibeEngineConfigWith is writeVibeEngineConfig for a machine whose policy may
// carry AllowEngineProviders.
func writeVibeEngineConfigWith(home string, creds *credentials, models []gatewayModel, engineProviders bool) error {
	if err := vibeManifest.writeConfig(home, creds, models, withVibeMistral(engineProviders)); err != nil {
		return err
	}
	return writeVibeExtras(home, vibeModels(models))
}

// writeVibeExtras is the Vibe-private half of the config write: the model -> efforts
// record and the empty trust list.
func writeVibeExtras(home string, vm []vibeModel) error {
	efforts := map[string][]string{}
	for _, m := range vm {
		if m.Reasoning {
			efforts[m.ID] = vibeEfforts
		}
	}
	eb, _ := json.Marshal(efforts)
	if err := writeFileAtomic(filepath.Join(home, vibeEffortsFile), eb, 0o600); err != nil {
		return fmt.Errorf("writing Vibe efforts: %w", err)
	}
	return resetVibeTrust(home)
}

// resetVibeTrust makes the trust list empty: a folder that got trusted some way
// (a prompt Vibe answered itself, a copied file) would load that repository's own
// .vibe/ config, which could loosen the floor.
func resetVibeTrust(home string) error {
	return writeFileAtomic(filepath.Join(home, "trusted_folders.toml"), []byte("trusted = []\nuntrusted = []\n"), 0o600)
}

// readVibeEfforts reads galopin's model -> efforts record (empty when absent).
func readVibeEfforts(home string) map[string][]string {
	out := map[string][]string{}
	if b, err := os.ReadFile(filepath.Join(home, vibeEffortsFile)); err == nil {
		_ = json.Unmarshal(b, &out)
	}
	return out
}

// readVibeModels reads model id -> context window back from galopin's config.toml
// (an absent or unreadable file is no models); the diff `models refresh` prints and
// the context meter use it.
func readVibeModels(path string) (map[string]int, error) {
	body, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	out := map[string]int{}
	var name, prov string
	ctx := 0
	flush := func() {
		// Only galopin's gateway models: Vibe's own Mistral models (policy
		// AllowEngineProviders) are not part of the discovery diff.
		if name != "" && ctx > 0 && prov != vibeMistralProvider {
			out[name] = ctx
		}
		name, prov, ctx = "", "", 0
	}
	for _, line := range strings.Split(string(body), "\n") {
		line = strings.TrimSpace(line)
		switch {
		case line == "[[models]]":
			flush()
		case strings.HasPrefix(line, "name = "):
			name, _ = strconv.Unquote(strings.TrimPrefix(line, "name = "))
		case strings.HasPrefix(line, "provider = "):
			prov, _ = strconv.Unquote(strings.TrimPrefix(line, "provider = "))
		case strings.HasPrefix(line, "max_context_length = ") && name != "":
			ctx, _ = strconv.Atoi(strings.TrimPrefix(line, "max_context_length = "))
		}
	}
	flush()
	return out, nil
}

// vibeConfigEntry is one [[models]] block of the Vibe home's config.toml, as
// writeVibeEngineConfig writes them.
type vibeConfigEntry struct {
	alias    string // the id Vibe selects the model by
	provider string // the provider the model is reached through
	label    string // display_name, empty when there is none
	context  int
	images   bool
}

// vibeConfigEntries parses the [[models]] blocks of the Vibe home's config.toml, and
// the active_model line that names the active one (read outside the blocks, where the
// writer puts it). Read back from the file, so it is what Vibe itself was given. An
// absent or unreadable file is no entries.
func vibeConfigEntries(home string) (entries []vibeConfigEntry, active string) {
	body, err := os.ReadFile(filepath.Join(home, "config.toml"))
	if err != nil {
		return nil, ""
	}
	var cur *vibeConfigEntry
	flush := func() {
		if cur != nil && cur.alias != "" {
			entries = append(entries, *cur)
		}
		cur = nil
	}
	for _, line := range strings.Split(string(body), "\n") {
		line = strings.TrimSpace(line)
		if line == "[[models]]" {
			flush()
			cur = &vibeConfigEntry{}
			continue
		}
		if strings.HasPrefix(line, "active_model = ") && cur == nil {
			active, _ = strconv.Unquote(strings.TrimPrefix(line, "active_model = "))
			continue
		}
		if cur == nil {
			continue
		}
		switch {
		case strings.HasPrefix(line, "alias = "):
			cur.alias, _ = strconv.Unquote(strings.TrimPrefix(line, "alias = "))
		case strings.HasPrefix(line, "provider = "):
			cur.provider, _ = strconv.Unquote(strings.TrimPrefix(line, "provider = "))
		case strings.HasPrefix(line, "display_name = "):
			cur.label, _ = strconv.Unquote(strings.TrimPrefix(line, "display_name = "))
		case strings.HasPrefix(line, "max_context_length = "):
			cur.context, _ = strconv.Atoi(strings.TrimPrefix(line, "max_context_length = "))
		case line == "supports_images = true":
			cur.images = true
		}
	}
	flush()
	return entries, active
}

// vibeConfiguredModels is the model list galopin wrote into the Vibe home's config.toml
// ([[models]] blocks, as writeVibeEngineConfig writes them): the id is the alias Vibe
// selects a model by, the label its display name (the id when there is none). The
// active model is the one the config names first. An absent or unreadable file is no
// models. The provider line is not used here: which of these are gateway models is
// vibeModelProvider's call, per model.
func vibeConfiguredModels(home string) []backend.Model {
	entries, active := vibeConfigEntries(home)
	out := make([]backend.Model, 0, len(entries))
	for _, e := range entries {
		label := e.label
		if label == "" {
			label = e.alias
		}
		out = append(out, backend.Model{
			ID:            e.alias,
			Label:         label,
			ContextWindow: e.context,
			Images:        e.images,
			IsDefault:     e.alias == active,
		})
	}
	return out
}

// vibeModelProvider is the ACP backend's ModelProvider for Vibe: the gateway provider
// id for a model whose [[models]] entry in galopin's config.toml names galopin's proxy
// as its provider, "" for any other — a model under another provider is local, not a
// gateway model, and the free-model gate refuses it. This asks which provider to stamp,
// not whether an id is already a gateway model (policy.IsGatewayModel); keep it reading
// the config file. The file is read on every call, so a `models refresh` that rewrote it
// counts without a restart.
func vibeModelProvider(home string) func(modelID string) string {
	return func(modelID string) string {
		entries, _ := vibeConfigEntries(home)
		for _, e := range entries {
			if e.alias == modelID && e.provider == vibeProviderName {
				return policy.GatewayProviderID
			}
		}
		return ""
	}
}

// vibeErrorHint turns Vibe's "Missing API key for mistral provider" (JSON-RPC -32000, on
// a turn or a model change to one of Vibe's own Mistral models with no sign-in found)
// into what to do about it. Anything else is left as Vibe said it.
func vibeErrorHint(message string) string {
	l := strings.ToLower(message)
	if strings.Contains(l, "missing") && strings.Contains(l, vibeMistralProvider) &&
		(strings.Contains(l, "api key") || strings.Contains(l, strings.ToLower(vibeMistralKeyVar))) {
		return "Vibe has no Mistral sign-in on this computer. Sign in with Vibe itself ('vibe --setup'), then try again; restart 'galopin run' if it still fails."
	}
	return ""
}

// vibeEnv is the supervised Vibe's environment: the caller's, with every provider
// credential and VIBE_* setting removed (they override its config file), and its home
// set to galopin's. The loopback proxy is exempt from any HTTP proxy the machine
// configures.
func vibeEnv(home string, base []string) []string { return vibeManifest.environ(home, base) }

// vibeCommand is the argv galopin runs: the pinned, hash-verified copy the install line
// put in galopin's own directory. A vibe-acp from PATH is not used, whatever it is. An
// override is possible only by setting GALOPIN_VIBE_BIN, which `run` logs loudly.
func vibeCommand() ([]string, error) { return vibeManifest.command() }

// vibeOverrideWarning is non-empty when Vibe comes from the override, and says so.
func vibeOverrideWarning() string { return vibeManifest.overrideWarning() }

// vibeInstalledNote says whether Vibe is there.
func vibeInstalledNote() string {
	cmd, err := vibeCommand()
	if err != nil {
		return "warning: " + err.Error()
	}
	return "Mistral Vibe found at " + cmd[0] + "."
}

// startVibeBackend starts the ACP backend over `vibe-acp` (see startEngineBackend).
func startVibeBackend(ctx context.Context, opts *runOptions, credsPath, stateDir string, pol policy.Policy, protect func(string, string) bool, logf func(string, ...any)) (runningBackend, error) {
	return startEngineBackend(ctx, vibeManifest, credsPath, pol, protect, logf)
}

// vibeModelsDiffFromFile compares a previous model list with the new one.
func vibeModelsDiff(old map[string]int, now []vibeModel) *modelsDiff {
	gm := make([]gooseModel, len(now))
	for i, m := range now {
		gm[i] = gooseModel{ID: m.ID, Context: m.Context}
	}
	return diffModelIDs(old, gm)
}

// vibeKeepAccountEnv puts the user's Vibe sign-in within reach of the supervised Vibe,
// for a machine that kept Vibe's own providers (policy.AllowEngineProviders). galopin has
// no login of its own: the user signs in with Vibe (`vibe --setup`, or any ACP client).
// Vibe 3.1.3 looks for MISTRAL_API_KEY in the environment, then in the .env of its
// VIBE_HOME, then in the OS keyring. The keyring needs nothing here. env is the child's
// environment (MISTRAL_* already stripped, VIBE_HOME galopin's); base is galopin's own.
// MISTRAL_API_KEY is carried over from base when it is set there, else from the user's
// own Vibe home .env (their VIBE_HOME as galopin sees it, else ~/.vibe), and only that
// one variable. The value is never logged, printed or written anywhere by galopin.
func vibeKeepAccountEnv(env, base []string) []string {
	if v := vibeBaseKey(base); v != "" {
		return append(env, vibeMistralKeyVar+"="+v)
	}
	if v := vibeUserEnvFileKey(base); v != "" {
		return append(env, vibeMistralKeyVar+"="+v)
	}
	return env
}

// vibeBaseKey is a non-empty MISTRAL_API_KEY in env (Vibe ignores an empty one).
func vibeBaseKey(env []string) string {
	for i := len(env) - 1; i >= 0; i-- {
		if v, ok := strings.CutPrefix(env[i], vibeMistralKeyVar+"="); ok {
			return v
		}
	}
	return ""
}

// vibeUserVibeHome is the Vibe home the user's own Vibe uses: VIBE_HOME if galopin's
// environment sets it, else ~/.vibe (vibe/utils/vibe_home.py).
func vibeUserVibeHome(base []string) string {
	for i := len(base) - 1; i >= 0; i-- {
		if v, ok := strings.CutPrefix(base[i], "VIBE_HOME="); ok && v != "" {
			if strings.HasPrefix(v, "~/") {
				if h, err := os.UserHomeDir(); err == nil {
					v = filepath.Join(h, v[2:])
				}
			}
			return v
		}
	}
	if h, err := os.UserHomeDir(); err == nil {
		return filepath.Join(h, ".vibe")
	}
	return ""
}

// vibeUserEnvFileKey reads MISTRAL_API_KEY from the user's own Vibe home .env: the plain
// KEY=value lines `vibe --setup` writes (an `export ` prefix and quotes are accepted).
// Nothing else in the file is kept.
func vibeUserEnvFileKey(base []string) string {
	home := vibeUserVibeHome(base)
	if home == "" {
		return ""
	}
	body, err := os.ReadFile(filepath.Join(home, vibeEnvFile))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(body), "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "export "))
		k, v, ok := strings.Cut(line, "=")
		if !ok || strings.TrimSpace(k) != vibeMistralKeyVar {
			continue
		}
		v = strings.TrimSpace(v)
		if n := len(v); n >= 2 && (v[0] == '"' || v[0] == '\'') && v[n-1] == v[0] {
			v = v[1 : n-1]
		} else if i := strings.Index(v, " #"); i >= 0 {
			v = strings.TrimSpace(v[:i])
		}
		return v
	}
	return ""
}
