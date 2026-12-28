package acp

import (
	"context"
	"testing"
	"time"

	"galopin/internal/backend"
)

// The updates Vibe 3.2.9 sends for a show_user call: the finished one repeats the kind
// ("other") and leaves the title out. The call keeps its name and carries the file.
// Another tool's call never does, whatever its title and its output say.
func TestVibeShowUserCallIsPresented(t *testing.T) {
	const out = `{"shown":true,"path":"luma.html","kind":"html","title":"Luma","size":40,"revision":"r","message":"m"}`
	b, fa := newBackend(t)
	ctx := context.Background()
	s, _ := b.CreateSession(ctx, "/w", backend.CreateSessionOptions{})
	ch, _ := b.Subscribe(ctx)
	_ = b.Prompt(ctx, "/w", s.ID, backend.Prompt{Text: "x"})
	pr := <-fa.promptReqs
	call := func(id, tool, title string) {
		meta := map[string]any{"effect_kind": "tool", "tool_name": tool}
		fa.update(s.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": id, "kind": "other", "status": "in_progress", "title": title, "_meta": meta})
		fa.update(s.ID, map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": id, "kind": "other", "status": "completed", "_meta": meta,
			"content": []any{map[string]any{"type": "content", "content": map[string]any{"type": "text", "text": out}}}})
	}
	call("real", "mcp_galopin.show_user", "mcp_galopin.show_user")
	call("titled", "scratchpad", "mcp_galopin.show_user")
	call("elsewhere", "mcp_other.show_user", "mcp_other.show_user")
	fa.respond(pr.id, map[string]any{"stopReason": "end_turn"})
	drainEvents(t, ch, s.ID, 3*time.Second, isIdle)
	tr, _ := b.Transcript(ctx, "/w", s.ID)
	parts := map[string]backend.Part{}
	for _, m := range tr.Messages {
		for _, p := range m.Parts {
			parts[p.CallID] = p
		}
	}
	real := parts["real"]
	if real.Tool != "mcp_galopin.show_user" || real.Presented == nil || real.Presented.Path != "luma.html" {
		t.Errorf("show_user: tool %q presented %+v", real.Tool, real.Presented)
	}
	for _, id := range []string{"titled", "elsewhere"} {
		if p, ok := parts[id]; !ok || p.Presented != nil {
			t.Errorf("%s: found %v, presented %+v", id, ok, p.Presented)
		}
	}
}
