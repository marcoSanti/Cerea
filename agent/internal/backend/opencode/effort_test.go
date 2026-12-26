package opencode

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"galopin/internal/backend"
)

// fakeOpencode answers the few endpoints these tests touch, recording the
// last model selection written to the session (2.x keeps the variant on the
// session's model, not on the prompt).
func fakeOpencode(t *testing.T) (*Backend, *map[string]any) {
	t.Helper()
	b, last, _ := fakeOpencodeStarting(t, 0)
	return b, last
}

// fakeOpencodeStarting is fakeOpencode whose model list is still empty for the
// first emptyLists reads, as just after opencode starts. The last result counts
// the model selections written.
func fakeOpencodeStarting(t *testing.T, emptyLists int) (*Backend, *map[string]any, *int) {
	t.Helper()
	var lastModel map[string]any
	var writes, reads int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/model"):
			body, _ := io.ReadAll(r.Body)
			lastModel = nil
			writes++
			_ = json.Unmarshal(body, &lastModel)
			w.WriteHeader(http.StatusNoContent)
		case strings.HasSuffix(r.URL.Path, "/prompt") && r.Method == http.MethodPost:
			_, _ = io.WriteString(w, `{"data":{}}`)
		case r.URL.Path == "/api/model":
			if reads++; reads <= emptyLists {
				_, _ = io.WriteString(w, `{"data":[]}`)
				return
			}
			_, _ = io.WriteString(w, `{"data":[
				{"id":"thinker","modelID":"thinker","providerID":"pystino","name":"Thinker","enabled":true,"capabilities":{"tools":true,"input":["text"],"output":["text"]},
				 "variants":[{"id":"high"},{"id":"low"},{"id":"medium"},{"id":"off","disabled":true}]},
				{"id":"plain","modelID":"plain","providerID":"pystino","name":"Plain","enabled":true,"capabilities":{"tools":true,"input":["text"],"output":["text"]},"variants":[]}]}`)
		case r.URL.Path == "/api/model/default":
			_, _ = io.WriteString(w, `{"data":{"id":"thinker","providerID":"pystino"}}`)
		case strings.HasPrefix(r.URL.Path, "/api/session/"):
			_, _ = io.WriteString(w, `{"data":{"id":"ses_1","title":"t"}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	host, portStr, _ := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))
	port, _ := strconv.Atoi(portStr)
	return New(Config{Hostname: host, Port: port, Password: "x"}), &lastModel, &writes
}

func TestSetEffortIsSentAsTheVariant(t *testing.T) {
	b, last := fakeOpencode(t)
	ctx := context.Background()
	s, err := b.SetEffort(ctx, "/ws", "ses_1", "high")
	if err != nil {
		t.Fatal(err)
	}
	if s.Effort != "high" {
		t.Errorf("session effort = %q, want high", s.Effort)
	}
	if err := b.Prompt(ctx, "/ws", "ses_1", backend.Prompt{Text: "go"}); err != nil {
		t.Fatal(err)
	}
	ref, _ := (*last)["model"].(map[string]any)
	if ref["variant"] != "high" || ref["id"] != "thinker" || ref["providerID"] != "pystino" {
		t.Fatalf("model selection = %v, want the default model with variant high", *last)
	}

	// Cleared: the prompt goes out on the model's default.
	if _, err := b.SetEffort(ctx, "/ws", "ses_1", ""); err != nil {
		t.Fatal(err)
	}
	if err := b.Prompt(ctx, "/ws", "ses_1", backend.Prompt{Text: "go"}); err != nil {
		t.Fatal(err)
	}
	ref, _ = (*last)["model"].(map[string]any)
	if _, ok := ref["variant"]; ok {
		t.Fatalf("model selection = %v, want no variant once cleared", *last)
	}
}

// A session saved with a level its model no longer offers goes out on the
// model's default (opencode 2 fails a turn with an unknown variant), and the
// session stops showing the level. The same on a fresh galopin, which has not
// written this session's model yet.
func TestStoredEffortTheModelLacksIsNotSent(t *testing.T) {
	for _, modelID := range []string{"", "pystino/thinker", "pystino/plain"} {
		b, last := fakeOpencode(t)
		ctx := context.Background()
		if err := b.setOverlay("ses_1", sessionOverlay{ModelID: modelID, Effort: "max"}); err != nil {
			t.Fatal(err)
		}
		if err := b.Prompt(ctx, "/ws", "ses_1", backend.Prompt{Text: "go"}); err != nil {
			t.Fatal(err)
		}
		ref, _ := (*last)["model"].(map[string]any)
		if _, ok := ref["variant"]; ok || ref == nil {
			t.Errorf("%q: model selection = %v, want the model without a variant", modelID, *last)
		}
		if got := b.getOverlay("ses_1").Effort; got != "" {
			t.Errorf("%q: stored effort = %q, want none", modelID, got)
		}
	}
}

// Right after a start the model may not be listed yet: the stored level then goes
// out unchecked, and the next prompt checks it instead of taking it as settled.
func TestStoredEffortIsCheckedAgainOnceTheModelIsListed(t *testing.T) {
	for _, modelID := range []string{"", "pystino/thinker"} {
		for _, tc := range []struct {
			stored, want string
			writes       int
		}{{"max", "", 2}, {"high", "high", 1}} {
			b, last, writes := fakeOpencodeStarting(t, 1)
			ctx := context.Background()
			if err := b.setOverlay("ses_1", sessionOverlay{ModelID: modelID, Effort: tc.stored}); err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 3; i++ {
				if err := b.Prompt(ctx, "/ws", "ses_1", backend.Prompt{Text: "go"}); err != nil {
					t.Fatal(err)
				}
			}
			ref, _ := (*last)["model"].(map[string]any)
			if got, _ := ref["variant"].(string); got != tc.want || ref == nil {
				t.Errorf("%q/%s: model selection = %v, want variant %q", modelID, tc.stored, *last, tc.want)
			}
			if got := b.getOverlay("ses_1").Effort; got != tc.want {
				t.Errorf("%q/%s: stored effort = %q, want %q", modelID, tc.stored, got, tc.want)
			}
			if *writes != tc.writes {
				t.Errorf("%q/%s: %d selections written, want %d", modelID, tc.stored, *writes, tc.writes)
			}
		}
	}
}

func TestEffortOrderPutsXhighBeforeMax(t *testing.T) {
	got := variantIDs(map[string]any{"max": nil, "xhigh": nil, "high": nil, "minimal": nil})
	if !reflect.DeepEqual(got, []string{"minimal", "high", "xhigh", "max"}) {
		t.Errorf("order = %v", got)
	}
}

func TestModelsListTheirEffortsLowToHigh(t *testing.T) {
	b, _ := fakeOpencode(t)
	models, err := b.Models(context.Background(), "/ws")
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]backend.Model{}
	for _, m := range models {
		byID[m.ID] = m
	}
	if got := byID["pystino/thinker"].Efforts; !reflect.DeepEqual(got, []string{"low", "medium", "high"}) {
		t.Errorf("thinker efforts = %v, want low, medium, high (the disabled one dropped)", got)
	}
	if got := byID["pystino/plain"].Efforts; len(got) != 0 {
		t.Errorf("plain efforts = %v, want none", got)
	}
}
