// Package browserstage holds the files Cerea stages for the browser's file fields (ADR 0144):
// a conversation file the user approved sending to a page, written under galopin's own browser
// state so a path-taking tool (Playwright's browser_file_upload) can name it.
//
// One folder per stage (`<root>/<id>`, 0700, `id` 32 lowercase hex chosen by Cerea), one file in
// it (0600). Everything is confined with os.Root: a name is a single plain segment, an id is hex,
// so nothing can leave the root. The bytes arrive in order, are checked against the size and
// sha256 Cerea announced, and only then renamed to their name: a half-written file is never
// offered. Removing a stage removes its folder; stages older than MaxAge and every stage left by
// an earlier run are removed too, so nothing outlives the task that asked for it.
package browserstage

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Limits.
const (
	// MaxFileBytes is what one staged file may be: the same 100 MiB as the deployment's default
	// for a browser upload (CHAT_BROWSER_MAX_FILE_MB); Cerea checks its own setting first.
	MaxFileBytes = 100 << 20
	// MaxChunkBytes is the most one call may carry decoded (Cerea sends at most 3 MiB).
	MaxChunkBytes = 8 << 20
	// MaxStages is how many stages may be open at once.
	MaxStages = 16
	// MaxAge is how long a stage may sit before the next call removes it.
	MaxAge = time.Hour
	// maxNameBytes is the longest file name taken.
	maxNameBytes = 200
)

// Error is a refusal with the wire code galopin answers with.
type Error struct {
	Code string // "invalid", "too_large", "not_found", "unavailable"
	Msg  string
}

func (e *Error) Error() string { return e.Msg }

func fail(code, format string, a ...any) *Error {
	return &Error{Code: code, Msg: fmt.Sprintf(format, a...)}
}

var idRe = regexp.MustCompile(`^[0-9a-f]{32}$`)

type stage struct {
	name     string
	size     int64
	sum      string
	received int64
	h        hash.Hash
	file     *os.File
	at       time.Time
	path     string // set when complete
}

// Stager owns the staging root.
type Stager struct {
	mu     sync.Mutex
	root   string
	now    func() time.Time
	stages map[string]*stage
}

// New removes what an earlier run left in the root. It does not create the root (nor the output
// folder it lives in): that happens at the first stage, so a computer that never uploads keeps no
// browser folders, and the files connector, which appears when the browser's output folder exists,
// does not appear because of staging.
func New(root string) (*Stager, error) {
	entries, err := os.ReadDir(root)
	if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	for _, e := range entries {
		_ = os.RemoveAll(filepath.Join(root, e.Name()))
	}
	return &Stager{root: root, now: time.Now, stages: map[string]*stage{}}, nil
}

// openRoot makes the root (0700) on first use and opens it.
func (s *Stager) openRoot() (*os.Root, error) {
	if err := os.MkdirAll(s.root, 0o700); err != nil {
		return nil, err
	}
	_ = os.Chmod(s.root, 0o700)
	return os.OpenRoot(s.root)
}

// Root is the staging folder.
func (s *Stager) Root() string { return s.root }

// Chunk is one call's worth of a file.
type Chunk struct {
	ID     string
	Name   string
	Size   int64
	SHA256 string
	Offset int64
	Data   string // base64
}

// Result answers a Put.
type Result struct {
	Received int64  `json:"received"`
	Complete bool   `json:"complete"`
	Path     string `json:"path,omitempty"`
}

func validName(name string) error {
	if name == "" || len(name) > maxNameBytes || !utf8.ValidString(name) {
		return fail("invalid", "name is empty, too long or not text")
	}
	if name == "." || name == ".." || name == ".part" || strings.ContainsAny(name, "/\\\x00:") {
		return fail("invalid", "name must be one plain file name")
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return fail("invalid", "name has a control character")
		}
	}
	return nil
}

// Put takes the next chunk of a file. The first chunk (offset 0) opens the stage; each later one
// must continue exactly where the last ended. The last one completes it: the size and sha256 must
// be the announced ones, then the file takes its name and the answer carries its absolute path.
func (s *Stager) Put(c Chunk) (*Result, error) {
	if !idRe.MatchString(c.ID) {
		return nil, fail("invalid", "id must be 32 lowercase hex characters")
	}
	if len(c.Data) > base64.StdEncoding.EncodedLen(MaxChunkBytes) {
		return nil, fail("too_large", "a chunk is at most %d MiB", MaxChunkBytes>>20)
	}
	data, err := base64.StdEncoding.DecodeString(c.Data)
	if err != nil {
		return nil, fail("invalid", "data is not base64")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked()

	st := s.stages[c.ID]
	if st == nil {
		if c.Offset != 0 {
			return nil, fail("not_found", "no such stage")
		}
		if err := validName(c.Name); err != nil {
			return nil, err
		}
		if c.Size < 0 || c.Size > MaxFileBytes {
			return nil, fail("too_large", "a staged file is at most %d MiB", MaxFileBytes>>20)
		}
		if b, err := hex.DecodeString(c.SHA256); err != nil || len(b) != sha256.Size {
			return nil, fail("invalid", "sha256 must be 64 hex characters")
		}
		if len(s.stages) >= MaxStages {
			return nil, fail("too_large", "too many files are staged at once")
		}
		root, err := s.openRoot()
		if err != nil {
			return nil, fail("unavailable", "the staging folder is not available")
		}
		defer root.Close()
		if err := root.Mkdir(c.ID, 0o700); err != nil {
			return nil, fail("invalid", "that stage already exists")
		}
		dir, err := root.OpenRoot(c.ID)
		if err != nil {
			return nil, fail("unavailable", "cannot open the stage")
		}
		defer dir.Close()
		f, err := dir.OpenFile(".part", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			_ = os.RemoveAll(filepath.Join(s.root, c.ID))
			return nil, fail("unavailable", "cannot write the stage")
		}
		st = &stage{name: c.Name, size: c.Size, sum: strings.ToLower(c.SHA256), h: sha256.New(), file: f}
		s.stages[c.ID] = st
	}
	st.at = s.now()
	if c.Offset != st.received {
		s.dropLocked(c.ID)
		return nil, fail("invalid", "chunks must arrive in order")
	}
	if st.received+int64(len(data)) > st.size {
		s.dropLocked(c.ID)
		return nil, fail("invalid", "the file is longer than announced")
	}
	if _, err := st.file.Write(data); err != nil {
		s.dropLocked(c.ID)
		return nil, fail("unavailable", "cannot write the stage")
	}
	st.h.Write(data)
	st.received += int64(len(data))
	if st.received < st.size {
		return &Result{Received: st.received}, nil
	}
	if hex.EncodeToString(st.h.Sum(nil)) != st.sum {
		s.dropLocked(c.ID)
		return nil, fail("invalid", "the file is not the one described (sha256 differs)")
	}
	if err := st.file.Sync(); err != nil {
		s.dropLocked(c.ID)
		return nil, fail("unavailable", "cannot write the stage")
	}
	_ = st.file.Close()
	st.file = nil
	// Both names are plain (hex id, one validated segment) and the folder is ours alone (0700).
	if err := os.Rename(filepath.Join(s.root, c.ID, ".part"), filepath.Join(s.root, c.ID, st.name)); err != nil {
		s.dropLocked(c.ID)
		return nil, fail("unavailable", "cannot finish the stage")
	}
	st.path = filepath.Join(s.root, c.ID, st.name)
	return &Result{Received: st.received, Complete: true, Path: st.path}, nil
}

// PutFile stages a file that is already on this computer (a file of a shared folder, opened by
// the caller under the shared-folder rules): it is copied into a new stage with the same checks
// as Put, so every file a browser tool is given is one of this package's. src is closed here.
func (s *Stager) PutFile(id string, src *os.File, size int64, name string) (*Result, error) {
	defer src.Close()
	if !idRe.MatchString(id) {
		return nil, fail("invalid", "id must be 32 lowercase hex characters")
	}
	if err := validName(name); err != nil {
		return nil, err
	}
	if size < 0 || size > MaxFileBytes {
		return nil, fail("too_large", "a staged file is at most %d MiB", MaxFileBytes>>20)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sweepLocked()
	if len(s.stages) >= MaxStages {
		return nil, fail("too_large", "too many files are staged at once")
	}
	root, err := s.openRoot()
	if err != nil {
		return nil, fail("unavailable", "the staging folder is not available")
	}
	defer root.Close()
	if err := root.Mkdir(id, 0o700); err != nil {
		return nil, fail("invalid", "that stage already exists")
	}
	drop := func() { _ = os.RemoveAll(filepath.Join(s.root, id)) }
	dir, err := root.OpenRoot(id)
	if err != nil {
		drop()
		return nil, fail("unavailable", "cannot open the stage")
	}
	defer dir.Close()
	dst, err := dir.OpenFile(".part", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		drop()
		return nil, fail("unavailable", "cannot write the stage")
	}
	// One byte more than announced shows a file that grew while it was copied.
	n, err := io.Copy(dst, io.LimitReader(src, size+1))
	if err == nil && n != size {
		drop()
		_ = dst.Close()
		return nil, fail("invalid", "the file changed while it was copied")
	}
	if err == nil {
		err = dst.Sync()
	}
	if cerr := dst.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		drop()
		return nil, fail("unavailable", "cannot write the stage")
	}
	path := filepath.Join(s.root, id, name)
	if err := os.Rename(filepath.Join(s.root, id, ".part"), path); err != nil {
		drop()
		return nil, fail("unavailable", "cannot finish the stage")
	}
	s.stages[id] = &stage{name: name, size: size, received: size, at: s.now(), path: path}
	return &Result{Received: size, Complete: true, Path: path}, nil
}

// Remove deletes a stage's folder and file. An unknown id is not an error.
func (s *Stager) Remove(id string) (bool, error) {
	if !idRe.MatchString(id) {
		return false, fail("invalid", "id must be 32 lowercase hex characters")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, known := s.stages[id]
	s.dropLocked(id)
	return known, nil
}

func (s *Stager) dropLocked(id string) {
	if st := s.stages[id]; st != nil && st.file != nil {
		_ = st.file.Close()
	}
	delete(s.stages, id)
	_ = os.RemoveAll(filepath.Join(s.root, id))
}

func (s *Stager) sweepLocked() {
	now := s.now()
	for id, st := range s.stages {
		if now.Sub(st.at) > MaxAge {
			s.dropLocked(id)
		}
	}
}

// Has reports whether a stage is open (for tests).
func (s *Stager) Has(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, ok := s.stages[id]
	return ok
}
