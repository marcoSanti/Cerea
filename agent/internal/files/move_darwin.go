//go:build darwin

package files

import (
	"os"

	"golang.org/x/sys/unix"
)

// renameNoReplace moves from (in fromDir) to to (in toDir) through the two
// directories' own descriptors, failing with EEXIST rather than replacing.
func renameNoReplace(fromDir *os.Root, from string, toDir *os.Root, to string) error {
	a, err := fromDir.Open(".")
	if err != nil {
		return err
	}
	defer a.Close()
	b, err := toDir.Open(".")
	if err != nil {
		return err
	}
	defer b.Close()
	if err := unix.RenameatxNp(int(a.Fd()), from, int(b.Fd()), to, unix.RENAME_EXCL); err != nil {
		return &os.LinkError{Op: "renameatx_np", Old: from, New: to, Err: err}
	}
	return nil
}
