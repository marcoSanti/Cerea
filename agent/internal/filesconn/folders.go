// Package filesconn is galopin's built-in local connector "cerea-files"
// (PROTOCOL.md §10.8, ADR 0138): the files of the folders the user chose, served
// to the chat as MCP tools, in-process, on galopin's own file layer
// (internal/files: os.Root confinement, the deny list, revisions).
//
// This file is the folder list: files.json in galopin's config directory.
package filesconn

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"galopin/internal/fsutil"
)

// FileName is the folder list, beside credentials.json.
const FileName = "files.json"

// Folder is one shared folder.
type Folder struct {
	Path  string `json:"path"`
	Write bool   `json:"write"`
}

// Config is the content of files.json.
type Config struct {
	Folders []Folder `json:"folders"`
}

// Load reads <dir>/files.json. A missing file is an empty list; one that does
// not parse is an error (never silently an empty list that a later save would
// overwrite).
func Load(dir string) (Config, error) {
	body, err := fsutil.ReadFileOrEmpty(filepath.Join(dir, FileName))
	if err != nil {
		return Config{}, err
	}
	var c Config
	if len(strings.TrimSpace(string(body))) == 0 {
		return c, nil
	}
	if err := json.Unmarshal(body, &c); err != nil {
		return Config{}, fmt.Errorf("%s: %w", FileName, err)
	}
	return c, nil
}

// Save writes <dir>/files.json atomically, mode 0600.
func Save(dir string, c Config) error {
	if c.Folders == nil {
		c.Folders = []Folder{}
	}
	body, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return fsutil.WriteFileAtomic(filepath.Join(dir, FileName), append(body, '\n'), 0o600)
}

// NormalizePath makes p absolute ("~" is the home directory) and clean. With
// mustExist it must also be a directory.
func NormalizePath(p string, mustExist bool) (string, error) {
	p = strings.TrimSpace(p)
	if p == "" {
		return "", errors.New("a folder path is required")
	}
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, "~"+string(filepath.Separator)) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("locating the home directory: %w", err)
		}
		p = filepath.Join(home, p[1:])
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	abs = filepath.Clean(abs)
	if mustExist {
		st, err := os.Stat(abs)
		switch {
		case err != nil:
			return "", fmt.Errorf("%s: %w", abs, errors.Unwrap(err))
		case !st.IsDir():
			return "", fmt.Errorf("%s is not a folder", abs)
		}
	}
	return abs, nil
}

// Add shares path (or changes its write flag when it is already shared).
func (c *Config) Add(path string, write bool) {
	for i := range c.Folders {
		if c.Folders[i].Path == path {
			c.Folders[i].Write = write
			return
		}
	}
	c.Folders = append(c.Folders, Folder{Path: path, Write: write})
}

// Remove stops sharing path; it reports whether it was shared.
func (c *Config) Remove(path string) bool {
	for i := range c.Folders {
		if c.Folders[i].Path == path {
			c.Folders = append(c.Folders[:i], c.Folders[i+1:]...)
			return true
		}
	}
	return false
}

// SetWrite changes the write flag of a shared folder; it reports whether it was shared.
func (c *Config) SetWrite(path string, write bool) bool {
	for i := range c.Folders {
		if c.Folders[i].Path == path {
			c.Folders[i].Write = write
			return true
		}
	}
	return false
}

// Kinds of a Root.
const (
	KindFolder    = "folder"
	KindWorkspace = "workspace"
)

// Root is one folder the connector can serve: a folder the user shared, or an
// active workspace of an agent pairing (read-only).
type Root struct {
	Path    string `json:"path"`
	Write   bool   `json:"write"`
	Missing bool   `json:"missing"`
	Kind    string `json:"kind"`
}

// Roots is the connector's view of the folder list: the shared folders, then
// the workspaces (workspacePaths; a workspace never allows changes here, and a
// path that is also a shared folder stays the shared folder). Missing folders
// are marked, never dropped.
func Roots(c Config, workspacePaths []string) []Root {
	out := make([]Root, 0, len(c.Folders)+len(workspacePaths))
	seen := map[string]bool{}
	for _, f := range c.Folders {
		if f.Path == "" || seen[f.Path] {
			continue
		}
		seen[f.Path] = true
		out = append(out, Root{Path: f.Path, Write: f.Write, Missing: missing(f.Path), Kind: KindFolder})
	}
	ws := append([]string(nil), workspacePaths...)
	sort.Strings(ws)
	for _, p := range ws {
		if p == "" || seen[p] {
			continue
		}
		seen[p] = true
		out = append(out, Root{Path: p, Kind: KindWorkspace, Missing: missing(p)})
	}
	return out
}

func missing(p string) bool {
	st, err := os.Stat(p)
	return err != nil || !st.IsDir()
}
