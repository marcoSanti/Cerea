package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"path"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"galopin/internal/backend"
	"galopin/internal/files"
)

// show_user (PROTOCOL.md §6 "Agent tools", ADR 0108 item 2 amendment, ADR 0150): the
// agent presents one file of its workspace to the person: a card in the
// conversation that opens the file beside it (the chat's own artifact card and
// panel). The tool only names the file: Cerea fetches the bytes through
// files.read / files.download when the person looks.
//
// Permission class: none of the card-raising ones. It changes nothing, runs
// nothing and reaches no other session or computer; it points the person's own
// Cerea at a file the person's own file explorer could already open, under the
// same confinement and deny list. So it is never a card, on Plan, Ask, Allow
// and Auto alike, like session_list, schedule_list and connector_list. It
// refuses when the machine's files policy is off (the explorer would be too).
const (
	// maxShowText caps what Cerea renders as a page, document or source file
	// (html, svg, markdown, csv, mermaid, react, code, slides): they are
	// fetched whole into the browser and framed.
	maxShowText = 2 << 20
	// maxShowImage is the raster image cap: files.read serves an image whole
	// up to this size (files.MaxImageBytes).
	maxShowImage = files.MaxImageBytes
	// maxShowTitle / maxShowNote bound what a card prints.
	maxShowTitle = 120
	maxShowNote  = 500
	// showsPerWindow per session within showWindow: the brake on a loop.
	showsPerWindow = 20
	showWindow     = time.Minute
)

// codeExts are the source and plain-text extensions the chat shows as code
// (ADR 0150 item 1). A notebook (.ipynb) is JSON but opens as a file, not code.
var codeExts = map[string]bool{
	".py": true, ".js": true, ".mjs": true, ".ts": true, ".go": true, ".rs": true,
	".java": true, ".kt": true, ".c": true, ".h": true, ".cpp": true, ".hpp": true,
	".cs": true, ".rb": true, ".php": true, ".sh": true, ".bash": true, ".zsh": true,
	".ps1": true, ".sql": true, ".json": true, ".yaml": true, ".yml": true,
	".toml": true, ".ini": true, ".xml": true, ".css": true, ".scss": true,
	".txt": true, ".log": true,
}

// binaryExts never present as text, whatever `as` says: images and PDFs have
// their own kinds, and the rest (Office, archives, notebooks) are downloads.
var binaryExts = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".webp": true, ".pdf": true,
	".docx": true, ".xlsx": true, ".pptx": true, ".doc": true, ".xls": true, ".ppt": true,
	".odt": true, ".ods": true, ".odp": true, ".epub": true, ".zip": true, ".gz": true,
	".tar": true, ".tgz": true, ".7z": true, ".rar": true, ".bz2": true, ".xz": true,
	".ipynb": true,
}

// showAs are the kinds `as` may name: the text kinds the extension cannot tell.
var showAs = []string{"slides", "react", "mermaid", "code", "html", "markdown"}

// sniffSize is how much of a file `as` looks at to tell text from binary.
const sniffSize = 8 << 10

// showKind is the card kind an extension presents as, and the size cap that
// kind has (0: the download cap).
func showKind(rel string) (kind string, limit int64) {
	ext := strings.ToLower(path.Ext(rel))
	switch ext {
	case ".html", ".htm":
		return "html", maxShowText
	case ".svg":
		return "svg", maxShowText
	case ".md", ".markdown":
		return "markdown", maxShowText
	case ".csv":
		return "csv", maxShowText
	case ".mmd", ".mermaid":
		return "mermaid", maxShowText
	case ".jsx", ".tsx":
		return "react", maxShowText
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		return "image", maxShowImage
	case ".pdf":
		return "pdf", files.MaxDownloadBytes
	}
	if codeExts[ext] {
		return "code", maxShowText
	}
	return "file", files.MaxDownloadBytes
}

// showKindAs is showKind with the agent's `as` applied: the named text kind,
// when the file is text. Empty `as` is the extension's kind. The content check
// (looksLikeText) is the caller's, since it needs the file.
func showKindAs(rel, as string) (kind string, limit int64, err error) {
	as = strings.ToLower(strings.TrimSpace(as))
	if as == "" {
		kind, limit = showKind(rel)
		return kind, limit, nil
	}
	ok := false
	for _, k := range showAs {
		ok = ok || k == as
	}
	if !ok {
		return "", 0, refuse("argument \"as\" must be one of %s (got %q)", strings.Join(showAs, ", "), as)
	}
	if binaryExts[strings.ToLower(path.Ext(rel))] {
		return "", 0, refuse("%q is not a text file, so it cannot be shown as %s (omit \"as\": images, PDFs and other files show by their own kind)", rel, as)
	}
	return as, maxShowText, nil
}

// looksLikeText reports whether the start of a file is text: no NUL byte and
// valid UTF-8 (a rune cut by the end of the chunk is not counted against it).
func looksLikeText(b []byte, more bool) bool {
	if bytes.IndexByte(b, 0) >= 0 {
		return false
	}
	if more {
		for i := 0; i < utf8.UTFMax-1 && len(b) > 0 && !utf8.Valid(b); i++ {
			b = b[:len(b)-1]
		}
	}
	return utf8.Valid(b)
}

// cleanLine trims s, drops control characters and cuts it to n runes.
func cleanLine(s string, n int) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) && r != '\n' {
			return -1
		}
		if r == '\n' {
			return ' '
		}
		return r
	}, strings.TrimSpace(s))
	if utf8.RuneCountInString(s) > n {
		s = string([]rune(s)[:n-1]) + "…"
	}
	return s
}

// showResult is the tool's answer: JSON the model reads, and the record the
// backend lifts onto the tool part (backend.LiftPresented) so the card
// survives a reload with the transcript.
type showResult struct {
	Shown bool `json:"shown"`
	backend.Presented
	Message string `json:"message"`
}

// showUser implements show_user.
func (at *agentTools) showUser(_ context.Context, tc *toolCaller, call backend.ToolCall) (string, error) {
	m, err := decodeObject(call.Args, "the arguments", "path", "title", "note", "as")
	if err != nil {
		return "", err
	}
	str := func(key string) (string, error) {
		v, ok := m[key]
		if !ok || string(v) == "null" {
			return "", nil
		}
		var s string
		if json.Unmarshal(v, &s) != nil {
			return "", refuse("argument %q must be a string", key)
		}
		return s, nil
	}
	rawPath, err := str("path")
	if err != nil {
		return "", err
	}
	title, err := str("title")
	if err != nil {
		return "", err
	}
	note, err := str("note")
	if err != nil {
		return "", err
	}
	as, err := str("as")
	if err != nil {
		return "", err
	}
	rawPath = strings.TrimSpace(rawPath)
	if rawPath == "" {
		return "", refuse("path is required: the file in your workspace to show (relative to your working directory, or absolute)")
	}
	if !at.mc.pol.FilesAllowed() {
		return "", refuse("this machine's owner turned the file browser off, so files cannot be shown to the person from here")
	}
	ws, ok := at.mc.workspaces.Get(tc.workspaceID)
	if !ok {
		return "", refuse("this session's workspace is not one galopin knows")
	}

	// The path is resolved against the session's folder, then must lie in the
	// workspace the person's file explorer is rooted at. os.Root (files.Present)
	// then refuses a ".." or symlink that leaves it.
	abs := rawPath
	if !filepath.IsAbs(abs) {
		abs = filepath.Join(tc.dir, abs)
	}
	rel, err := filepath.Rel(filepath.Clean(ws.Path), filepath.Clean(abs))
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", refuse("only a file inside this workspace can be shown (%s)", ws.Path)
	}
	rel = filepath.ToSlash(rel)

	key := "show:" + tc.session.ID
	at.mu.Lock()
	now := at.now()
	at.sendLog[key] = recent(at.sendLog[key], now, showWindow)
	if len(at.sendLog[key]) >= showsPerWindow {
		at.mu.Unlock()
		return "", refuse("show_user rate limit: at most %d files per minute; show the person the ones that matter", showsPerWindow)
	}
	at.sendLog[key] = append(at.sendLog[key], now)
	at.mu.Unlock()

	pr, err := at.mc.files.Present(ws.Path, rel)
	if err != nil {
		switch {
		case errors.Is(err, files.ErrNotFound):
			return "", refuse("there is no file %q in the workspace", rel)
		case errors.Is(err, files.ErrForbidden):
			return "", refuse("%q cannot be shown: it is protected by this machine's policy or leaves the workspace", rel)
		case errors.Is(err, files.ErrInvalid):
			return "", refuse("%q cannot be shown: it is not a regular file inside the workspace", rel)
		}
		return "", refuse("%q cannot be shown: %v", rel, err)
	}
	kind, limit, err := showKindAs(pr.Path, as)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(as) != "" {
		f, _, err := at.mc.files.OpenRegular(ws.Path, pr.Path)
		if err != nil {
			return "", refuse("%q cannot be shown: %v", pr.Path, err)
		}
		buf := make([]byte, sniffSize)
		n, _ := io.ReadFull(f, buf)
		f.Close()
		if !looksLikeText(buf[:n], pr.Size > int64(n)) {
			return "", refuse("%q is not a text file (it has binary content), so it cannot be shown as %s", pr.Path, strings.ToLower(strings.TrimSpace(as)))
		}
	}
	if pr.Size > limit {
		return "", refuse("%q is too large to show (%d bytes; the limit for this kind of file is %d bytes)", pr.Path, pr.Size, limit)
	}
	title = cleanLine(title, maxShowTitle)
	if title == "" {
		title = path.Base(pr.Path)
	}
	out := showResult{
		Shown: true,
		Presented: backend.Presented{
			Path: pr.Path, Kind: kind, Title: title, Note: cleanLine(note, maxShowNote),
			Mime: pr.Mime, Size: pr.Size, Revision: pr.Revision,
		},
		Message: "Shown to the person as a card in their conversation; they open it from there. Do not paste its content again. If you change the file later, call show_user again to show it anew.",
	}
	b, err := json.Marshal(out)
	if err != nil {
		return "", err
	}
	return string(b), nil
}
