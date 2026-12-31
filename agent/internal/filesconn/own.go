package filesconn

// galopin's own folders and files (credentials, files.json, the kept copies) are
// never part of a shared folder, also when one holds them or lies inside them.
// They are told apart by the file itself (os.SameFile) on the folders that
// exist, so case, links and short names make no difference.

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"galopin/internal/foldname"
)

type ownItem struct {
	path string
	// info is the item, or the nearest folder above it that exists.
	info os.FileInfo
	// missing are the folded names below info that are not there yet.
	missing []string
}

// guard is galopin's own paths as they are on disk now: built once per call.
type guard struct{ items []ownItem }

func newGuard(paths []string) *guard {
	g := &guard{}
	for _, p := range paths {
		if p == "" {
			continue
		}
		abs, err := filepath.Abs(p)
		if err != nil {
			continue
		}
		it := ownItem{path: abs}
		for at := abs; ; at = filepath.Dir(at) {
			if info, err := os.Stat(at); err == nil {
				it.info = info
				break
			}
			if filepath.Dir(at) == at {
				break
			}
			it.missing = append(it.missing, foldname.Fold(filepath.Base(at)))
		}
		if it.info != nil {
			slices.Reverse(it.missing)
			g.items = append(g.items, it)
		}
	}
	return g
}

// covers reports whether p is one of galopin's own or below one. p need not
// exist: what is missing of it is judged by the folders that do.
func (g *guard) covers(p string) bool {
	var below []string // folded names under at, nearest last
	for at := p; ; at = filepath.Dir(at) {
		if info, err := os.Stat(at); err == nil {
			for _, it := range g.items {
				if len(below) >= len(it.missing) && os.SameFile(info, it.info) &&
					slices.Equal(below[:len(it.missing)], it.missing) {
					return true
				}
			}
		}
		if filepath.Dir(at) == at {
			return false
		}
		below = slices.Insert(below, 0, foldname.Fold(filepath.Base(at)))
	}
}

// reaches reports whether p, as spelled or where its links lead, is one of
// galopin's own or below one. A path whose real location cannot be worked out
// counts as reaching one.
func (g *guard) reaches(p string) bool {
	if g.covers(p) {
		return true
	}
	anc := p
	for filepath.Dir(anc) != anc {
		if _, err := os.Lstat(anc); err == nil {
			break
		}
		anc = filepath.Dir(anc)
	}
	real, err := filepath.EvalSymlinks(anc)
	return err != nil || g.covers(filepath.Join(real, strings.TrimPrefix(p, anc)))
}

// IsOwn reports whether the absolute path p is, or lies inside, one of the
// folders and files in own, by the same comparison the shared folders use.
func IsOwn(own []string, p string) bool { return newGuard(own).reaches(p) }

// Matcher is IsOwn for the many paths of one file operation under base: own is
// looked up on disk once and each folder is judged once. A file is looked at
// itself only in a folder that directly holds one of own, or when it is a link.
// A link loop, or a path below a link to nothing, leads to no file of galopin's.
// The function is not safe for concurrent use.
func Matcher(own []string, base string) func(abs string) bool {
	g := newGuard(own)
	base = filepath.Clean(base)
	// holders are the folders directly holding one of own. A file of galopin's
	// with a second name (a hard link) can be anywhere.
	var holders []os.FileInfo
	anywhere := false
	for _, it := range g.items {
		switch len(it.missing) {
		case 0:
			for _, p := range it.spellings() {
				if info, err := os.Stat(filepath.Dir(p)); err == nil {
					holders = append(holders, info)
				}
			}
			anywhere = anywhere || (it.info.Mode().IsRegular() && hasOtherNames(it.path, it.info))
		case 1:
			holders = append(holders, it.info)
		}
	}
	full := func(p string) bool {
		return g.covers(p) || (!leadsNowhere(p) && g.reaches(p))
	}

	type folder struct {
		own bool
		// plain are the entries that are neither links nor anything unusual;
		// empty when every entry has to be looked at.
		plain map[string]bool
	}
	folders := map[string]*folder{}
	var judge func(dir string) *folder
	one := func(p string) bool {
		d := judge(filepath.Dir(p))
		if d.own {
			return true
		}
		return !d.plain[filepath.Base(p)] && full(p)
	}
	judge = func(dir string) *folder {
		if d, ok := folders[dir]; ok {
			return d
		}
		d := &folder{}
		if strings.HasPrefix(dir, strings.TrimSuffix(base, string(filepath.Separator))+string(filepath.Separator)) {
			d.own = one(dir)
		} else {
			d.own = full(dir)
		}
		folders[dir] = d
		if d.own || anywhere {
			return d
		}
		info, err := os.Stat(dir)
		if err != nil || slices.ContainsFunc(holders, func(h os.FileInfo) bool { return os.SameFile(h, info) }) {
			return d
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return d
		}
		d.plain = make(map[string]bool, len(entries))
		for _, e := range entries {
			if e.Type().IsRegular() || e.IsDir() {
				d.plain[e.Name()] = true
			}
		}
		return d
	}
	return one
}

// leadsNowhere reports whether p is, or lies below, a link that leads to
// nothing or back to itself.
func leadsNowhere(p string) bool {
	for at := p; filepath.Dir(at) != at; at = filepath.Dir(at) {
		info, err := os.Lstat(at)
		if err != nil {
			continue
		}
		if info.Mode()&os.ModeSymlink == 0 {
			return false
		}
		_, err = os.Stat(at)
		return errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ELOOP)
	}
	return false
}

// spellings is an item's path as given and with its links resolved.
func (it ownItem) spellings() []string {
	if real, err := filepath.EvalSymlinks(it.path); err == nil && real != it.path {
		return []string{it.path, real}
	}
	return []string{it.path}
}

// within reports whether the folder dir holds one of galopin's own, at any depth.
func (g *guard) within(dir os.FileInfo) bool {
	for _, it := range g.items {
		if len(it.missing) > 0 {
			continue
		}
		for _, p := range it.spellings() {
			for at := filepath.Dir(p); ; at = filepath.Dir(at) {
				if info, err := os.Stat(at); err == nil && os.SameFile(info, dir) {
					return true
				}
				if filepath.Dir(at) == at {
					break
				}
			}
		}
	}
	return false
}

// childrenIn lists galopin's own that lie directly in the folder dir, so that a
// listing looks at its entries only there.
func (g *guard) childrenIn(dir os.FileInfo) []os.FileInfo {
	var out []os.FileInfo
	for _, it := range g.items {
		if len(it.missing) > 0 {
			continue
		}
		for _, p := range it.spellings() {
			if info, err := os.Stat(filepath.Dir(p)); err == nil && os.SameFile(info, dir) {
				out = append(out, it.info)
				break
			}
		}
	}
	return out
}
