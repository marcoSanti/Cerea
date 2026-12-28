package filesconn

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"galopin/internal/fsutil"
)

// The copies of replaced files, for Undo (PROTOCOL.md §10.8): a directory of
// galopin's own, never inside a shared folder. Each entry is <id>.data, the bytes
// the file held, and <id>.json, what they were.
const (
	undoMaxAge   = 30 * 24 * time.Hour
	undoMaxBytes = 1 << 30
	// undoStale is how old a half-made entry is before it counts as left over by
	// a crash: a younger one may be a write in progress, also of a second galopin
	// on the same state directory.
	undoStale = time.Hour
	// undoSweepEvery is how often a running galopin expires copies.
	undoSweepEvery = time.Hour
	// undoRoom is kept spare in an entry, so that completing it after the file
	// was replaced needs no new room on a disk that may be full.
	undoRoom = 256
)

var undoID = regexp.MustCompile(`^[0-9a-f]{32}$`)

type undoEntry struct {
	ID     string    `json:"id"`
	Root   string    `json:"root"`
	Path   string    `json:"path"`
	Before string    `json:"before"`
	After  string    `json:"after"` // "" until the file was replaced
	Size   int64     `json:"size"`
	Mode   uint32    `json:"mode"`
	Time   time.Time `json:"time"`
	// Undone marks what is left of an entry that was used: it answers a repeat
	// of the same undo, and has no bytes.
	Undone bool `json:"undone,omitempty"`
}

type undoStore struct {
	dir      string
	now      func() time.Time
	maxBytes int64
	// write stores an entry's description (a variable for tests).
	write func(path string, body []byte) error
	// mu serialises what changes the directory in this process.
	mu sync.Mutex
}

func newUndoStore(dir string) *undoStore {
	return &undoStore{dir: dir, now: time.Now, maxBytes: undoMaxBytes, write: writeInPlace}
}

func (u *undoStore) meta(id string) string { return filepath.Join(u.dir, id+".json") }
func (u *undoStore) data(id string) string { return filepath.Join(u.dir, id+".data") }

func (u *undoStore) save(e undoEntry) error {
	body, err := json.Marshal(e)
	if err != nil {
		return err
	}
	return u.write(u.meta(e.ID), body)
}

// writeInPlace writes body over the file at path when it fits in it, padded
// with spaces to the same size, so that nothing has to be allocated; else (a new
// entry, with undoRoom to spare) it replaces the file atomically.
func writeInPlace(path string, body []byte) error {
	info, err := os.Lstat(path)
	if err != nil || info.Size() < int64(len(body)) {
		return fsutil.WriteFileAtomic(path, padded(body, len(body)+undoRoom), 0o600)
	}
	f, err := os.OpenFile(path, os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(padded(body, int(info.Size())))
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}

func padded(body []byte, size int) []byte {
	out := bytes.Repeat([]byte{' '}, size)
	copy(out, body)
	return out
}

// keep stores body as what e's file held, and answers the new entry's id.
func (u *undoStore) keep(e undoEntry, body []byte) (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	e.ID = hex.EncodeToString(b[:])
	e.Size, e.Time = int64(len(body)), u.now()
	u.mu.Lock()
	defer u.mu.Unlock()
	if err := os.MkdirAll(u.dir, 0o700); err != nil {
		return "", err
	}
	if err := os.Chmod(u.dir, 0o700); err != nil {
		return "", err
	}
	f, err := os.OpenFile(u.data(e.ID), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", err
	}
	_, err = f.Write(body)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = u.save(e)
	}
	if err != nil {
		u.remove(e.ID)
		return "", err
	}
	return e.ID, nil
}

// commit says the file was replaced and is now at revision after. When that
// cannot be stored, the entry stays incomplete, bytes and all, until the sweep
// takes it as left over.
func (u *undoStore) commit(id, after string) error {
	u.mu.Lock()
	defer u.mu.Unlock()
	e, err := u.read(id)
	if err != nil {
		return err
	}
	e.After = after
	return u.save(e)
}

func (u *undoStore) drop(id string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.remove(id)
}

func (u *undoStore) remove(id string) {
	_ = os.Remove(u.meta(id))
	_ = os.Remove(u.data(id))
}

func (u *undoStore) read(id string) (undoEntry, error) {
	var e undoEntry
	body, err := os.ReadFile(u.meta(id))
	if err != nil {
		return e, err
	}
	if err := json.Unmarshal(body, &e); err != nil {
		return e, err
	}
	if e.ID != id {
		return e, errors.New("the entry names another id")
	}
	return e, nil
}

// load answers a finished entry that has not expired, with its bytes; an undone
// one has none.
func (u *undoStore) load(id string) (undoEntry, []byte, bool) {
	if !undoID.MatchString(id) {
		return undoEntry{}, nil, false
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	e, err := u.read(id)
	if err != nil || e.After == "" || u.now().Sub(e.Time) > undoMaxAge {
		return undoEntry{}, nil, false
	}
	if e.Undone {
		return e, nil, true
	}
	f, err := os.Open(u.data(id))
	if err != nil {
		return undoEntry{}, nil, false
	}
	defer f.Close()
	body, err := io.ReadAll(f)
	if err != nil || int64(len(body)) != e.Size {
		return undoEntry{}, nil, false
	}
	return e, body, true
}

// entries lists the readable entries, and the ids of every file named like one.
func (u *undoStore) entries() (list []undoEntry, ids map[string]bool, names []fs.DirEntry) {
	names, _ = os.ReadDir(u.dir)
	ids = map[string]bool{}
	for _, n := range names {
		id, ext, _ := strings.Cut(n.Name(), ".")
		if !undoID.MatchString(id) || (ext != "json" && ext != "data") || ids[id] {
			continue
		}
		ids[id] = true
		if e, err := u.read(id); err == nil {
			list = append(list, e)
		}
	}
	return list, ids, names
}

// restored notes that an entry was used, keeping only what answers a repeat,
// and moves on the entry that ended where it started, so that the change before
// it can be undone next.
func (u *undoStore) restored(undone undoEntry, revision string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	_ = os.Remove(u.data(undone.ID))
	undone.Undone = true
	if err := u.save(undone); err != nil {
		u.remove(undone.ID)
	}
	list, _, _ := u.entries()
	for _, e := range list {
		if !e.Undone && e.Path == undone.Path && e.After == undone.Before {
			e.After = revision
			if err := u.save(e); err != nil {
				u.remove(e.ID)
			}
		}
	}
}

// sweep removes what is over 30 days old, what a crash left, and then the oldest
// beyond the size limit, never the entry keepID.
func (u *undoStore) sweep(keepID string) {
	u.mu.Lock()
	defer u.mu.Unlock()
	now := u.now()
	list, ids, names := u.entries()
	age := func(name string) time.Duration {
		info, err := os.Lstat(filepath.Join(u.dir, name))
		if err != nil {
			return 0
		}
		return now.Sub(info.ModTime())
	}
	whole := map[string]bool{}
	var kept []undoEntry
	var total int64
	for _, e := range list {
		info, err := os.Lstat(u.data(e.ID))
		switch {
		case now.Sub(e.Time) > undoMaxAge:
		case e.Undone:
			whole[e.ID] = true
			continue
		case err != nil || e.After == "":
			if age(e.ID+".json") > undoStale {
				break
			}
			whole[e.ID] = true
			total += e.Size
			continue
		default:
			whole[e.ID] = true
			total += info.Size()
			kept = append(kept, e)
			continue
		}
		u.remove(e.ID)
		delete(ids, e.ID)
	}
	// A file of the pair alone, an entry that cannot be read, a temporary file.
	for _, n := range names {
		id, _, _ := strings.Cut(n.Name(), ".")
		if ids[id] && whole[id] {
			continue
		}
		if age(n.Name()) > undoStale {
			_ = os.Remove(filepath.Join(u.dir, n.Name()))
		}
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].Time.Before(kept[j].Time) })
	for _, e := range kept {
		if total <= u.maxBytes {
			break
		}
		if e.ID == keepID {
			continue
		}
		total -= e.Size
		u.remove(e.ID)
	}
}

// RunUndoSweeper expires the copies now and then while ctx lasts, also on a
// computer where nothing is being replaced.
func (s *Server) RunUndoSweeper(ctx context.Context) {
	if s.undo == nil {
		return
	}
	s.undo.sweep("")
	tick := time.NewTicker(undoSweepEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			s.undo.sweep("")
		}
	}
}
