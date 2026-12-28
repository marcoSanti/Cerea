package files

import (
	"fmt"
	"io"
)

// ReadWhole reads one regular file whole, up to max bytes, and answers the
// revision of exactly those bytes: it is taken from the open handle before and
// after reading, and a file that changed in between is refused (it would be a
// torn copy, or newer than its revision says). The rules are OpenRegular's. A
// file over max answers ErrTooLarge with its size.
func (s *Service) ReadWhole(root, rel string, max int64) (body []byte, revision string, size int64, err error) {
	f, p, err := s.OpenRegular(root, rel)
	if err != nil {
		return nil, "", 0, err
	}
	defer f.Close()
	if p.Size > max {
		return nil, "", p.Size, ErrTooLarge
	}
	before, err := f.Stat()
	if err != nil {
		return nil, "", 0, mapFSErr(err)
	}
	body, err = io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, "", 0, err
	}
	afterRead()
	after, err := f.Stat()
	if err != nil {
		return nil, "", 0, mapFSErr(err)
	}
	revision = revisionOf(before)
	if revisionOf(after) != revision || int64(len(body)) != before.Size() {
		return nil, "", 0, fmt.Errorf("%w: the file changed while it was read: read it again", ErrInvalid)
	}
	return body, revision, int64(len(body)), nil
}

// afterRead runs between ReadWhole's read and its check: a seam for tests to
// change the file in that window. A no-op in production.
var afterRead = func() {}
