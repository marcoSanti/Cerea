package main

import (
	"context"
	"encoding/json"
	"testing"

	"galopin/internal/backend"
)

// previewingBackend is revertingBackend plus the preview capability.
type previewingBackend struct{ revertingBackend }

func (p *previewingBackend) Capabilities() backend.Capabilities {
	return backend.Capabilities{Revert: true, RevertFiles: true, RevertPreview: true}
}
func (p *previewingBackend) RevertPreview(context.Context, string, string, string) ([]string, error) {
	return nil, nil
}

func TestOpSessionRevertPreview(t *testing.T) {
	back := &previewingBackend{}
	mc := newTestMachine(t, back)
	trackTestSession(t, mc, "s1")
	ctx := context.Background()
	args := json.RawMessage(`{"sessionId":"s1","messageId":"m2"}`)

	if _, operr := mc.Handle(ctx, "session.revertPreview", json.RawMessage(`{"sessionId":"s1"}`)); operr == nil || operr.Code != "invalid" {
		t.Fatalf("preview without messageId = %+v, want invalid", operr)
	}
	res, operr := mc.Handle(ctx, "session.revertPreview", args)
	if operr != nil {
		t.Fatalf("preview: %+v", operr)
	}
	if body, _ := json.Marshal(res); string(body) != `{"files":[]}` {
		t.Fatalf("answer = %s", body)
	}
	mc.mat.ApplyBackendEvent(ctx, backend.BackendEvent{SessionID: "s1", Event: backend.Event{Kind: backend.EventStatus, Status: backend.StatusBusy}})
	if _, operr := mc.Handle(ctx, "session.revertPreview", args); operr == nil || operr.Code != "invalid" {
		t.Fatalf("preview mid-turn = %+v, want invalid", operr)
	}
	if len(back.reverted) != 0 {
		t.Fatalf("a preview rolled back: %v", back.reverted)
	}

	// without the capability
	other := newTestMachine(t, &revertingBackend{})
	trackTestSession(t, other, "s1")
	if _, operr := other.Handle(ctx, "session.revertPreview", args); operr == nil || operr.Code != "unsupported" {
		t.Fatalf("preview on a backend without it = %+v, want unsupported", operr)
	}
}
