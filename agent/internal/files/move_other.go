//go:build !linux && !darwin

package files

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
)

// renameNoReplace is a check then a rename by path: without a no-replace
// rename call, a file appearing between the two is the one thing it cannot see.
func renameNoReplace(fromDir *os.Root, from string, toDir *os.Root, to string) error {
	dst := filepath.Join(toDir.Name(), to)
	if _, err := os.Lstat(dst); err == nil {
		return fs.ErrExist
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return os.Rename(filepath.Join(fromDir.Name(), from), dst)
}
