package filesconn

import (
	"os"
	"syscall"
)

// hasOtherNames reports whether the file has more than one name (hard links).
func hasOtherNames(path string, _ os.FileInfo) bool {
	f, err := os.Open(path)
	if err != nil {
		return true
	}
	defer f.Close()
	var d syscall.ByHandleFileInformation
	if err := syscall.GetFileInformationByHandle(syscall.Handle(f.Fd()), &d); err != nil {
		return true
	}
	return d.NumberOfLinks > 1
}
