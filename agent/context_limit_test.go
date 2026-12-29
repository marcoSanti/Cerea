package main

import (
	"encoding/json"
	"testing"
)

// Every engine's window comes from both limits the gateway publishes: a model
// with only its input cap set must not fall back to the default window.
func TestContextLimitReadsBothGatewayLimits(t *testing.T) {
	for _, c := range []struct {
		name, limits string
		want         int
	}{
		{"neither", `"context_window":null,"max_input_tokens":null`, defaultContextWindow},
		{"window only", `"context_window":200000`, 200000},
		{"input cap only", `"context_window":null,"max_input_tokens":1000000`, 1000000},
		{"cap below the window", `"context_window":200000,"max_input_tokens":150000`, 150000},
		{"cap above the window", `"context_window":200000,"max_input_tokens":900000`, 200000},
	} {
		t.Run(c.name, func(t *testing.T) {
			var m gatewayModel
			if err := json.Unmarshal([]byte(`{"id":"m",`+c.limits+`}`), &m); err != nil {
				t.Fatal(err)
			}
			// opencode takes both: the window, and a cap that is below it.
			limit := modelEntries([]gatewayModel{m})["m"].Limit
			got := limit.Context
			if limit.Input > 0 {
				got = min(got, limit.Input)
			}
			if got != c.want || (m.ContextWindow > 0 && limit.Context != m.ContextWindow) {
				t.Errorf("opencode: %+v, want %d", *limit, c.want)
			}
			for _, id := range []string{"vibe", "goose"} {
				if got := manifestEngine(id).engineModels([]gatewayModel{m})[0].Context; got != c.want {
					t.Errorf("%s: %d, want %d", id, got, c.want)
				}
			}
		})
	}
}
