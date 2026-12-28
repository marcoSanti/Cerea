package acp

import (
	"context"
	"testing"
	"time"

	"galopin/internal/backend"
)

// The updates Vibe 3.2.9 sends for a show_user call: the finished one repeats the kind
// ("other") and leaves the title out. The call is named show_user, the only name Cerea keeps
// a copy for, and carries the file; so is the single finished call of a reopened session.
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
	fa.update(s.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": "reopened", "kind": "other", "status": "completed", "title": "mcp_galopin.show_user",
		"_meta":   map[string]any{"effect_kind": "tool", "tool_name": "mcp_galopin.show_user"},
		"content": []any{map[string]any{"type": "content", "content": map[string]any{"type": "text", "text": out}}}})
	// goose sends no tool_name: its exact title is the tool's
	fa.update(s.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": "goose", "title": "galopin: show user", "status": "completed",
		"content": []any{map[string]any{"type": "content", "content": map[string]any{"type": "text", "text": out}}}})
	fa.update(s.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": "goose-other", "title": "other: show user", "status": "completed",
		"content": []any{map[string]any{"type": "content", "content": map[string]any{"type": "text", "text": out}}}})
	// a bare "other" does not replace a name learned earlier
	fa.update(s.ID, map[string]any{"sessionUpdate": "tool_call", "toolCallId": "read", "kind": "read", "title": "Reading a.go"})
	fa.update(s.ID, map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "read", "kind": "other", "status": "completed"})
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
	for _, id := range []string{"real", "reopened", "goose"} {
		if p := parts[id]; p.Tool != "show_user" || p.Presented == nil || p.Presented.Path != "luma.html" {
			t.Errorf("%s: tool %q presented %+v", id, p.Tool, p.Presented)
		}
	}
	if parts["read"].Tool != "read" {
		t.Errorf("a bare kind other renamed the call to %q", parts["read"].Tool)
	}
	for _, id := range []string{"titled", "elsewhere", "goose-other"} {
		if p, ok := parts[id]; !ok || p.Presented != nil {
			t.Errorf("%s: found %v, presented %+v", id, ok, p.Presented)
		}
	}
}
