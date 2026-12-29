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

// The command of an ask is the whole line a call runs: nothing the call carries is left out
// unless it is known to leave the command as it is.
func TestAskMetadataCarriesTheWholeCommand(t *testing.T) {
	for _, c := range []struct {
		kind string
		raw  any
		want string
	}{
		{"other", map[string]any{"command": "ls", "timeout_secs": 3.0, "cwd": "/w", "path": "/w/a", "timeout": nil}, "ls"},
		{"other", map[string]any{"command": "tool", "args": "a --b"}, "tool a --b"},
		{"other", map[string]any{"command": "tool", "args": []any{"a", "--b=c"}}, "tool a --b=c"},
		{"other", map[string]any{"command": "tool", "args": []any{}}, "tool"},
		{"other", map[string]any{"command": []any{"tool", "a"}}, "tool a"},
		{"other", map[string]any{"command": "tool", "args": []any{"a", "; b", 1.0}}, "export ARG_args='a' ARG_args='; b' ARG_args='1'; tool"},
		{"other", map[string]any{"command": "tool", "args": "$(b)"}, "export ARG_args='$(b)'; tool"},
		{"other", map[string]any{"command": "tool #", "args": "b"}, "export ARG_args='b'; tool #"},
		{"other", map[string]any{"command": "tool", "host": "h&<", "args": "a"}, "export ARG_host='h&<'; tool a"},
		{"other", map[string]any{"command": "tool", "o": map[string]any{"p q": "it's", "r": true}}, `export ARG_NAME='o_p q' ARG_VALUE='it'\''s' ARG_o_r='true'; tool`},
		{"other", map[string]any{"command": "tool", "workdir": "/a", "cwd": "/b"}, "export ARG_cwd='/b'; tool"},
		{"other", map[string]any{"command": "tool", "cwd": []any{"/b"}}, "export ARG_cwd='/b'; tool"},
		{"execute", map[string]any{"command": "ls", "description": "d", "timeout": 1.0}, "ls"},
		{"other", map[string]any{"command": "ls", "description": "d"}, "export ARG_description='d'; ls"},
		{"other", map[string]any{"command": []any{"rm", 1.0}}, "export ARG_command='rm' ARG_command='1'"},
		{"other", map[string]any{"command": map[string]any{"program": "rm"}}, "export ARG_command_program='rm'"},
		{"execute", map[string]any{"command": "", "args": []any{"rm", "x"}}, "export ARG_args='rm' ARG_args='x'"},
		{"execute", map[string]any{"script": "rm x", "description": "d"}, "export ARG_description='d' ARG_script='rm x'"},
		{"execute", "rm x", "rm x"},
		{"execute", []any{"rm", "x"}, "export ARG_input='rm' ARG_input='x'"},
		{"other", map[string]any{"command": "ls", "a": "", "b": nil, "c": []any{}, "d": map[string]any{}}, "export ARG_a='' ARG_b='null' ARG_c='[]' ARG_d='{}'; ls"},
	} {
		m := askMetadata(map[string]any{"kind": c.kind, "rawInput": c.raw})
		if got := m["acp"].(map[string]any)["command"]; got != c.want {
			t.Errorf("%v: command %q, want %q", c.raw, got, c.want)
		}
		if key, patterns := (&Backend{}).NormalizeAsk(backend.PermissionRequest{Metadata: m}); key != "bash" || patterns[0] != c.want {
			t.Errorf("%v: key %q patterns %q", c.raw, key, patterns)
		}
	}
	both := askMetadata(map[string]any{"rawInput": map[string]any{"command": "t", "env": map[string]any{"A": "1"}, "x": "y"}})
	if got := both["acp"].(map[string]any)["command"]; got != "export A='1'; export ARG_x='y'; t" {
		t.Errorf("command %q", got)
	}
}

// Every file a call names is judged, wherever it is written.
func TestAskMetadataNamesEveryFile(t *testing.T) {
	raw := map[string]any{"path": "/a", "file_path": "/b", "destination": "/c", "content": "x"}
	for kind, want := range map[string][]string{"edit": {"/a", "/b", "/c"}, "move": {"/a", "/b", "/c"}, "read": {"/a", "/b"}} {
		m := askMetadata(map[string]any{"kind": kind, "rawInput": raw})
		if _, got := (&Backend{}).NormalizeAsk(backend.PermissionRequest{Metadata: m}); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %q", kind, got)
		}
	}
}

// A call that runs no command carries its arguments whole, and is decided as before.
func TestAskMetadataCarriesTheInput(t *testing.T) {
	for _, c := range []struct {
		kind, key string
		raw       any
		want      any
	}{
		{"other", "acp_other", map[string]any{"a": []any{1.0}}, map[string]any{"a": []any{1.0}}},
		{"fetch", "webfetch", map[string]any{"url": "https://a.b"}, map[string]any{"url": "https://a.b"}},
		{"other", "acp_other", "text", "text"},
		{"other", "acp_other", map[string]any{}, nil},
		{"other", "acp_other", nil, nil},
		{"execute", "bash", map[string]any{"command": "ls"}, nil},
	} {
		m := askMetadata(map[string]any{"kind": c.kind, "rawInput": c.raw})
		if got := m["acp"].(map[string]any)["input"]; !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s %v: input %v", c.kind, c.raw, got)
		}
		if key, _ := (&Backend{}).NormalizeAsk(backend.PermissionRequest{Metadata: m}); key != c.key {
			t.Errorf("%s %v: key %q", c.kind, c.raw, key)
		}
	}
}
