package acp

import (
	"reflect"
	"testing"

	"galopin/internal/backend"
)

// A call's environment reaches the metadata and the command, whatever its shape.
func TestAskMetadataCarriesTheEnvironment(t *testing.T) {
	for _, c := range []struct {
		env  any
		want string // the command, "" for the bare one
	}{
		{nil, ""},
		{map[string]any{}, ""},
		{[]any{}, ""},
		{map[string]any{"B": "it's", "A": "1 2"}, `export A='1 2' B='it'\''s'; ls`},
		{[]any{map[string]any{"name": "A", "value": "1"}, "B=2=3"}, `export A='1' B='2=3'; ls`},
		{"A=1", `export UNREADABLE_ENV='"A=1"'; ls`},
		{map[string]any{"A": 1.0}, `export UNREADABLE_ENV='{"A":1}'; ls`},
		{map[string]any{"A;rm": "1"}, `export UNREADABLE_ENV='{"A;rm":"1"}'; ls`},
		{[]any{"A"}, `export UNREADABLE_ENV='["A"]'; ls`},
	} {
		m := askMetadata(map[string]any{"kind": "execute", "rawInput": map[string]any{"command": "ls", "env": c.env}})
		acp := m["acp"].(map[string]any)
		want := c.want
		if want == "" {
			want = "ls"
		}
		if acp["command"] != want || (acp["env"] != nil) != (c.want != "") {
			t.Errorf("env %#v: command %q env %v, want %q", c.env, acp["command"], acp["env"], want)
		}
		if _, patterns := (&Backend{}).NormalizeAsk(backend.PermissionRequest{Metadata: m}); !reflect.DeepEqual(patterns, []string{want}) {
			t.Errorf("env %#v: patterns %q", c.env, patterns)
		}
	}
}

// A search the engine marks as a web search is one only when it names no command and no
// path; then, and only then, the call is named websearch.
func TestWebSearchIsNamedAsItIsDecided(t *testing.T) {
	for _, c := range []struct {
		raw  map[string]any
		want bool
	}{
		{map[string]any{"query": "q"}, true},
		{map[string]any{"query": "q", "command": "rg q"}, false},
		{map[string]any{"query": "q", "path": "/w"}, false},
		{map[string]any{}, false},
	} {
		call := map[string]any{"kind": "search", "title": "t", "rawInput": c.raw, "_meta": map[string]any{"effect_kind": "web_search"}}
		m := askMetadata(call)
		key, _ := (&Backend{}).NormalizeAsk(backend.PermissionRequest{Metadata: m})
		if (key == "websearch") != c.want || (m["query"] != nil) != c.want || (askToolName(call, m) == "websearch") != c.want {
			t.Errorf("%v: key %q name %q query %v", c.raw, key, askToolName(call, m), m["query"])
		}
	}
}

// The engine's mark is one of the fields a sparse ask is completed with.
func TestSparseAskTakesTheCallsMark(t *testing.T) {
	st := &sessionState{}
	st.rememberCall("c1", map[string]any{"kind": "search", "rawInput": map[string]any{"query": "q"}, "_meta": map[string]any{"effect_kind": "web_search"}})
	got := (&Backend{}).enrichAsk(st, map[string]any{"toolCallId": "c1"})
	if !isWebSearch(got) || askMetadata(got)["query"] != "q" {
		t.Errorf("enriched ask %v", got)
	}
}
