package files

import (
	"errors"
	"fmt"
	"io/fs"
	"path"
	"strings"
)

// ErrExists is a Move or Mkdir whose target is already there.
var ErrExists = errors.New("exists")

// Mkdir creates the folder rel and every missing folder above it, each one
// confined to the root (os.Root: no "..", no symlink out). An existing folder
// is fine; an existing file in the way is invalid. Deny-listed and .git names
// are forbidden.
func (s *Service) Mkdir(root, rel string) error {
	rel, err := CleanRel(rel)
	if err != nil {
		return err
	}
	if rel == "." {
		return nil
	}
	if isGitDir(rel) {
		return fmt.Errorf("%w: .git is not shown", ErrForbidden)
	}
	if s.Redacted(rel) {
		return fmt.Errorf("%w: hidden by this machine's policy", ErrForbidden)
	}
	r, err := openRoot(root)
	if err != nil {
		return err
	}
	defer r.Close()
	cur := ""
	for _, seg := range strings.Split(rel, "/") {
		cur = joinRel(orDot(cur), seg)
		info, err := r.Stat(cur)
		switch {
		case err == nil:
			if !info.IsDir() {
				return fmt.Errorf("%w: %s is a file, not a folder", ErrInvalid, cur)
			}
			continue
		case !errors.Is(err, fs.ErrNotExist):
			return mapFSErr(err)
		}
		if err := r.Mkdir(cur, 0o777); err != nil && !errors.Is(err, fs.ErrExist) {
			return mapFSErr(err)
		}
	}
	return nil
}

func orDot(s string) string {
	if s == "" {
		return "."
	}
	return s
}

// Move renames fromRel to toRel inside one root, never replacing what is at
// toRel: where the system can, the rename itself refuses (renameat2 with
// RENAME_NOREPLACE), so a file that appears meanwhile is not lost. A symlink is
// moved as itself, never followed. The destination's folder must exist. Both
// names are checked against the deny list and .git.
func (s *Service) Move(root, fromRel, toRel string) error {
	fromRel, err := CleanRel(fromRel)
	if err != nil {
		return err
	}
	toRel, err = CleanRel(toRel)
	if err != nil {
		return err
	}
	if fromRel == "." || toRel == "." {
		return fmt.Errorf("%w: the folder itself cannot be moved", ErrInvalid)
	}
	for _, rel := range []string{fromRel, toRel} {
		if isGitDir(rel) {
			return fmt.Errorf("%w: .git is not shown", ErrForbidden)
		}
		if s.Redacted(rel) {
			return fmt.Errorf("%w: hidden by this machine's policy", ErrForbidden)
		}
	}
	if fromRel == toRel {
		return fmt.Errorf("%w: the source and the destination are the same", ErrInvalid)
	}
	if strings.HasPrefix(toRel+"/", fromRel+"/") {
		return fmt.Errorf("%w: a folder cannot move into itself", ErrInvalid)
	}
	r, err := openRoot(root)
	if err != nil {
		return err
	}
	defer r.Close()
	if _, err := r.Lstat(fromRel); err != nil {
		return mapFSErr(err)
	}
	fromDir, err := r.OpenRoot(path.Dir(fromRel))
	if err != nil {
		return mapFSErr(err)
	}
	defer fromDir.Close()
	toDir, err := r.OpenRoot(path.Dir(toRel))
	if err != nil {
		return mapFSErr(err)
	}
	defer toDir.Close()
	if _, err := toDir.Lstat(path.Base(toRel)); err == nil {
		return fmt.Errorf("%w: %s already exists; a move never replaces it", ErrExists, toRel)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return mapFSErr(err)
	}
	if err := renameNoReplace(fromDir, path.Base(fromRel), toDir, path.Base(toRel)); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return fmt.Errorf("%w: %s already exists; a move never replaces it", ErrExists, toRel)
		}
		if errors.Is(err, fs.ErrNotExist) {
			return mapFSErr(err)
		}
		return err
	}
	return nil
}
