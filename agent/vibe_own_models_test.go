package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func stubVibeOwnModels(t *testing.T, l vibeOwnList) {
	t.Helper()
	old := findVibeOwnModels
	findVibeOwnModels = func(string, string, vibeSignIn, []string) vibeOwnList { return l }
	t.Cleanup(func() { findVibeOwnModels = old })
}

// usualVibeOwn is an account with the usual four models, or none.
func usualVibeOwn(signedIn bool) vibeOwnList {
	return vibeOwnList{mistral: signedIn, models: vibeUsualMistralModels}
}

const vibeListAnswer = `a stray line
{"models": [
 {"id":"mistral-large-4-0","label":"Mistral Large 4","aliases":["mistral-large-latest"],"context":1048576,"threshold":400000,"images":true,"temperature":null,"levels":["low","high"],"thinking":"high"},
 {"id":"mistral-medium-3-5","label":"Mistral Medium 3.5","aliases":["mistral-vibe-cli-latest"],"context":262144,"threshold":0,"images":true,"temperature":1,"levels":[],"thinking":""},
 {"id":"mistral-5-flash","label":"Mistral 5 Flash","aliases":[],"context":1048576,"threshold":0,"images":true,"temperature":null,"levels":["low"],"thinking":"low"},
 {"id":"other-lab-1","label":"Other Lab 1","aliases":[],"context":0,"threshold":0,"images":false,"temperature":0.6,"levels":[],"thinking":""}
], "locked": ["dear-1"], "cached": false}`

func vibeListed(t *testing.T) vibeOwnList {
	t.Helper()
	answer := strings.Replace(vibeListAnswer, "\n", "\x00", 1)
	list, err := parseVibeOwnModels([]byte(strings.Replace(strings.ReplaceAll(answer, "\n", " "), "\x00", "\n", 1) + "\n"))
	if err != nil {
		t.Fatal(err)
	}
	list.mistral = true
	return list
}

// A model that was listed before keeps its id, whatever Mistral calls it now; a new one gets
// the prefix that no gateway model has.
func TestVibeOwnModelsKeepTheirIDs(t *testing.T) {
	list := vibeListed(t)
	var got []string
	for _, m := range list.models {
		got = append(got, m.Name+"="+m.Alias)
	}
	want := "mistral-large-4-0=mistral-large-4-0 mistral-medium-3-5=mistral-medium-3.5 mistral-5-flash=own-account-mistral-5-flash other-lab-1=own-account-other-lab-1"
	if strings.Join(got, " ") != want {
		t.Errorf("ids = %v", got)
	}
	if n := list.note(); !strings.Contains(n, "other-lab-1") || !strings.Contains(n, "higher plan only: dear-1") {
		t.Errorf("note = %s", n)
	}
}

func TestVibeOwnModelsInTheConfig(t *testing.T) {
	home := t.TempDir()
	gw := []gatewayModel{{ID: "other-lab-1", ContextWindow: 50000}}
	if err := writeVibeEngineConfigWith(home, &credentials{ShimPort: 1, ShimSecret: "s"}, gw, vibeListed(t), true); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(home, "config.toml"))
	cfg := string(b)
	for _, want := range []string{
		`allowed_models = ["other-lab-1", "mistral-large-4-0", "mistral-medium-3-5", "mistral-5-flash"]`,
		"name = \"other-lab-1\"\nprovider = \"mistral\"\nalias = \"own-account-other-lab-1\"\ndisplay_name = \"Other Lab 1 (your Mistral account)\"\nsupports_images = false\ntemperature = 0.6\n",
		"alias = \"mistral-medium-3.5\"\ndisplay_name = \"Mistral Medium 3.5 (your Mistral account)\"\nmax_context_length = 262144\nsupports_images = true\ntemperature = 1\n",
		"thinking = \"high\"\nthinking_levels = [\"low\", \"high\"]\n",
	} {
		if !strings.Contains(cfg, want) {
			t.Errorf("missing %q in\n%s", want, cfg)
		}
	}
	if strings.Contains(cfg, "nano") {
		t.Error("a model the account does not list is offered")
	}
}

func TestVibeOwnModelsThatCannotBeRead(t *testing.T) {
	for out, want := range map[string]string{
		`{"error":"sign-in"}`:     "expired",
		`{"error":"unavailable"}`: "did not give it",
		"Traceback":               "not understood",
		"":                        "not understood",
	} {
		list, err := parseVibeOwnModels([]byte(out))
		if err == nil {
			err = list.err
		}
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v", out, err)
		}
	}
	n := vibeOwnList{models: vibeUsualMistralModels, err: errors.New("no answer in time")}.note()
	if !strings.Contains(n, "no answer in time") || !strings.Contains(n, "mistral-5-nano") {
		t.Errorf("note = %s", n)
	}
	if n := (vibeOwnList{}).note(); !strings.Contains(n, "lists no model") {
		t.Errorf("note = %s", n)
	}
}

// The list is asked for again while there is a sign-in, (a change of sign-in waits for a restart).
func TestVibeOwnModelsLoop(t *testing.T) {
	run := func() int {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		n := 0
		refreshVibeOwnModelsLoop(ctx, t.TempDir(), time.Millisecond, func(context.Context) error {
			if n++; n == 2 {
				cancel()
			}
			return nil
		})
		return n
	}
	stubVibeSignIn(t, vibeSignIn{ok: true})
	if n := run(); n < 2 {
		t.Errorf("asked %d times", n)
	}
}

// A gateway model keeps its id, its levels and its bill, whatever the user's own are called.
func TestVibeOwnModelsBesideTheGateways(t *testing.T) {
	home := t.TempDir()
	own := usualVibeOwn(true)
	own.user = []vibeUserModel{{Name: "b", Alias: "lab/b", TOML: "[[models]]\nname = \"b\"\nprovider = \"lab\"\nalias = \"lab/b\"\nmax_context_length = 9\n[models.foo]\nprovider = \"galopin\"\n"}, {Name: "c", Alias: "gw/c", TOML: "[[models]]\nname = \"c\"\nprovider = \"gw\"\nalias = \"gw/c\"\n"}}
	gw := []gatewayModel{{ID: "gw/c", ContextWindow: 50000}, {ID: "mistral-large-4-0", ContextWindow: 50000}}
	if err := writeVibeEngineConfigWith(home, &credentials{ShimPort: 1, ShimSecret: "s"}, gw, own, true); err != nil {
		t.Fatal(err)
	}
	efforts := readVibeEfforts(home)
	if efforts["mistral-large-4-0"] != nil || len(efforts["own-account-mistral-large-4-0"]) != 3 {
		t.Errorf("efforts = %v", efforts)
	}
	provider := vibeModelProvider(home)
	for id, gateway := range map[string]bool{"mistral-large-4-0": true, "gw/c": true, "own-account-mistral-large-4-0": false, "own-account-gw/c": false, "lab/b": false} {
		if (provider(id) != "") != gateway {
			t.Errorf("%s: gateway = %v", id, !gateway)
		}
	}
	if n := own.beside([]string{"gw/c", "mistral-large-4-0"}); n.has("gw/c") || n.has("mistral-large-4-0") || !n.has("own-account-mistral-large-4-0") || !n.has("own-account-gw/c") {
		t.Errorf("own = %+v", n)
	}
	old, _ := readVibeModels(filepath.Join(home, "config.toml"))
	if d := vibeModelsDiff(old, vibeModels(gw)); d.Changed() {
		t.Errorf("the same list counts as a change: %+v", d)
	}
}
