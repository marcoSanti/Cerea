//go:build !windows

package filesconn

import (
	"os"
	"syscall"
)

// hasOtherNames reports whether the file has more than one name (hard links).
func hasOtherNames(_ string, info os.FileInfo) bool {
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && st.Nlink > 1
}
