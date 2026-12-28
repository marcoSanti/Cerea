package filesconn

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"galopin/internal/files"
)

// undoTool is Cerea's alone: it is left out of tools/list, and Cerea refuses the
// name from anything but its own Undo button.
const undoTool = "undo_change"

// Keys of a result's _meta for Undo (PROTOCOL.md §10.8).
const (
	metaUndo      = "cerea/undo"
	metaUndoError = "cerea/undo_error"
	// metaReplaced names the revision that an undone change had left.
	metaReplaced = "cerea/replaced"
)

// copyBeforeReplace keeps the file at res, which must be at revision base, so
// that replacing it can be undone. It answers "" with tooBig for a file too
// large to keep, and "" alone where there is no store. An error means the file
// must not be replaced.
func (s *Server) copyBeforeReplace(res resolved, base string) (id string, tooBig bool, err error) {
	if s.undo == nil {
		return "", false, nil
	}
	body, rev, size, err := s.svc.ReadWhole(res.root.Path, res.rel, files.MaxTransferBytes)
	if errors.Is(err, files.ErrTooLarge) && size > files.MaxTransferBytes {
		return "", true, nil
	}
	if err == nil && rev != base {
		return "", false, bad("%s changed since it was read (or appeared): read it again before changing it", res.abs)
	}
	if err == nil {
		var mode uint32
		if info, serr := os.Lstat(res.abs); serr == nil {
			mode = uint32(info.Mode().Perm())
		}
		path, _ := throughLink(res)
		id, err = s.undo.keep(undoEntry{Root: res.root.Path, Path: path, Before: base, Mode: mode}, body)
	}
	if err != nil {
		return "", false, bad("%s was not replaced: a copy of the current file could not be kept for Undo (%v). Nothing was changed", res.abs, err)
	}
	return id, false, nil
}

// replaced finishes the copy made before a successful write and says so in the
// result.
func (s *Server) replaced(r *mcp.CallToolResult, res resolved, id string, tooBig bool, revision string) {
	if tooBig {
		if t, ok := r.Content[0].(*mcp.TextContent); ok {
			t.Text += fmt.Sprintf(". This cannot be undone: the file it replaced was over %s", humanSize(files.MaxTransferBytes))
		}
	}
	if id == "" {
		return
	}
	if err := s.undo.commit(id, revision); err != nil {
		if t, ok := r.Content[0].(*mcp.TextContent); ok {
			t.Text += ". This cannot be undone: the copy for Undo could not be completed"
		}
		return
	}
	s.undo.sweep(id)
	path, _ := throughLink(res)
	r.Meta[metaUndo] = map[string]any{"id": id, "path": path}
}

func undoFailure(code, format string, args ...any) *mcp.CallToolResult {
	r := failure(fmt.Errorf(format, args...))
	r.Meta = mcp.Meta{metaUndoError: code}
	return r
}

// undoChange puts back the file one replacement overwrote, under the rules a
// write has now, and only while the file is as that replacement left it.
func (s *Server) undoChange(ctx context.Context, args json.RawMessage) (*mcp.CallToolResult, error) {
	var a struct {
		ID string `json:"id"`
	}
	if err := decode(args, &a); err != nil {
		return nil, err
	}
	// One at a time: a second call for the same id finds it gone.
	s.undoing.Lock()
	defer s.undoing.Unlock()
	entry, body, ok := s.undo.load(a.ID)
	if !ok {
		return undoFailure("gone", "The earlier version is no longer kept on this computer"), nil
	}
	replaced := map[string]any{"path": entry.Path, "revision": entry.After}
	if entry.Undone {
		// A repeat, after an answer that got lost: nothing is touched.
		done := text("Already restored %s", entry.Path)
		done.Meta = mcp.Meta{metaReplaced: replaced}
		return done, nil
	}
	refuse := func(code, format string, args ...any) *mcp.CallToolResult {
		s.audit(undoTool, entry.Path, len(body), errors.New(code))
		return undoFailure(code, format, args...)
	}
	changed := func() *mcp.CallToolResult {
		return refuse("changed", "%s changed again since, so nothing was written", entry.Path)
	}
	res, err := s.resolve(entry.Path, true)
	if errors.Is(err, errMissing) {
		return refuse("missing", "Nothing was written: %v", err), nil
	}
	if err != nil {
		return refuse("folder", "Nothing was written: %v", err), nil
	}
	if now, _ := throughLink(res); now != entry.Path {
		return changed(), nil
	}
	cur, err := s.svc.Stat(res.root.Path, res.rel)
	switch {
	case errors.Is(err, files.ErrNotFound):
		return changed(), nil
	case err != nil:
		return refuse("failed", "Nothing was written: %v", err), nil
	case cur.Type != "file" || cur.Revision != entry.After:
		return changed(), nil
	}
	e, err := s.svc.WriteTransfer(res.root.Path, res.rel, body, &entry.After)
	if errors.Is(err, files.ErrConflict) {
		return changed(), nil
	}
	if err != nil {
		return refuse("failed", "Nothing was written: %v", err), nil
	}
	s.audit(undoTool, entry.Path, len(body), nil)
	s.undo.restored(entry, e.Revision)
	done := withFile(text("Restored %s (%d bytes; revision %s)", res.abs, e.Size, e.Revision), res, e.Revision)
	done.Meta[metaReplaced] = replaced
	return done, nil
}
