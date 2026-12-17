package filesconn

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// MaxDownloadPiece is the most one read_download call returns: 3 MiB, which is
// 4 MiB as base64, well inside the connector's message cap.
const MaxDownloadPiece = 3 << 20

// maxDownloadSize is the largest download read_download serves (Cerea's own
// limit is lower; this one keeps a runaway file from being hashed forever).
const maxDownloadSize = 1 << 30

// readDownload serves a file the browser downloaded, by its name in the
// browser's download folder, read only, in pieces. It is how Cerea brings a
// download into the conversation. Only a plain name is accepted (no folder, no
// "..", no dot name), only a regular file, and the file layer applies its own
// confinement and the machine's deny list on top.
func (s *Server) readDownload(ctx context.Context, args json.RawMessage) (*mcp.CallToolResult, error) {
	var a struct {
		Name   string `json:"name"`
		Offset int64  `json:"offset"`
		Length int64  `json:"length"`
	}
	if err := decode(args, &a); err != nil {
		return nil, err
	}
	dir := s.downloadsDir()
	if dir == "" {
		return nil, bad("this computer has no browser downloads folder")
	}
	name := a.Name
	if name == "" || strings.ContainsAny(name, "/\\\x00") || strings.HasPrefix(name, ".") {
		return nil, bad("read_download takes the name of a downloaded file, not a path")
	}
	if a.Offset < 0 || a.Length < 0 {
		return nil, bad("offset and length cannot be negative")
	}
	f, p, err := s.svc.OpenRegular(dir, name)
	if err != nil {
		return nil, bad("the download %q cannot be read: %v", name, err)
	}
	defer f.Close()
	if p.Size > maxDownloadSize {
		return nil, bad("the download %q is %s, too large to read", name, humanSize(p.Size))
	}
	out := map[string]any{"name": name, "size": p.Size}
	if a.Length == 0 {
		h := sha256.New()
		if _, err := io.Copy(h, io.LimitReader(f, p.Size+1)); err != nil {
			return nil, err
		}
		out["sha256"] = hex.EncodeToString(h.Sum(nil))
	} else {
		n := a.Length
		if n > MaxDownloadPiece {
			n = MaxDownloadPiece
		}
		buf := make([]byte, n)
		got, err := f.ReadAt(buf, a.Offset)
		if err != nil && err != io.EOF {
			return nil, err
		}
		out["offset"] = a.Offset
		out["length"] = got
		out["eof"] = a.Offset+int64(got) >= p.Size
		out["base64"] = base64.StdEncoding.EncodeToString(buf[:got])
	}
	body, _ := json.Marshal(out)
	return text("%s", body), nil
}
