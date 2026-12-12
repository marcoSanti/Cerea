package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"

	"galopin/internal/filesconn"
	"galopin/internal/workspaces"
)

const filesUsage = `galopin files — the folders this computer shares with the chat (the built-in
"cerea-files" connector, PROTOCOL.md §10.8).

Usage:
  galopin files list [--json] [--creds PATH]
  galopin files add PATH [--write] [--creds PATH]
  galopin files remove PATH [--creds PATH]
  galopin files set PATH --write|--no-write [--creds PATH]

  list    Print the shared folders and, on a machine paired to coding agents, its
          active workspaces (read-only). --json prints one object:
          {"folders":[{"path","write","missing","kind":"folder"|"workspace"}]}.
  add     Share a folder (made absolute; "~" is the home directory). By default
          the chat can only read it; --write allows changes (write, edit, create
          folders, move). Nothing can be deleted. Sharing an already shared
          folder with --write turns changes on.
  remove  Stop sharing a folder (the folder itself is untouched).
  set     Turn changes on or off for a shared folder.

The list is files.json in galopin's config directory, beside credentials.json
(--creds, or --state-dir, picks another directory), mode 0600. A running galopin
picks a change up within seconds. With no folder and no workspace the chat is
offered nothing. Names starting with a dot are never visible to the chat.
`

type filesOptions struct {
	creds, stateDir     string
	asJSON, write, noWr bool
	pos                 []string
}

// parseFilesArgs reads flags anywhere among the arguments (the desktop app puts
// --creds right after the command name).
func parseFilesArgs(args []string) (filesOptions, error) {
	var o filesOptions
	for i := 0; i < len(args); i++ {
		a := args[i]
		value := func() (string, error) {
			if k := strings.IndexByte(a, '='); k > 0 {
				return a[k+1:], nil
			}
			if i+1 >= len(args) {
				return "", fmt.Errorf("%s needs a value", a)
			}
			i++
			return args[i], nil
		}
		name := a
		if k := strings.IndexByte(a, '='); k > 0 && strings.HasPrefix(a, "--") {
			name = a[:k]
		}
		switch name {
		case "--creds":
			v, err := value()
			if err != nil {
				return o, err
			}
			o.creds = v
		case "--state-dir":
			v, err := value()
			if err != nil {
				return o, err
			}
			o.stateDir = v
		case "--json":
			o.asJSON = true
		case "--write":
			o.write = true
		case "--no-write":
			o.noWr = true
		default:
			if strings.HasPrefix(a, "-") && len(a) > 1 {
				return o, fmt.Errorf("unknown option %s\n\n%s", a, filesUsage)
			}
			o.pos = append(o.pos, a)
		}
	}
	return o, nil
}

// filesFolderRow is one row of 'files list --json'.
type filesFolderRow struct {
	Path    string `json:"path"`
	Write   bool   `json:"write"`
	Missing bool   `json:"missing"`
	Kind    string `json:"kind"`
}

func runFiles(args []string) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(os.Stderr, filesUsage)
		if len(args) == 0 {
			return exitError{code: 2, err: fmt.Errorf("a subcommand is required")}
		}
		return nil
	}
	o, err := parseFilesArgs(args)
	if err != nil {
		return err
	}
	if len(o.pos) == 0 {
		return fmt.Errorf("a subcommand is required\n\n%s", filesUsage)
	}
	sub, rest := o.pos[0], o.pos[1:]
	dir, err := connectorsStateDir(&connectorsOptions{creds: o.creds, stateDir: o.stateDir})
	if err != nil {
		return err
	}
	switch sub {
	case "list":
		if len(rest) > 0 {
			return fmt.Errorf("unexpected arguments: %s", strings.Join(rest, " "))
		}
		return filesList(dir, o.asJSON)
	case "add", "remove", "set":
		if len(rest) != 1 {
			return fmt.Errorf("galopin files %s needs exactly one folder path\n\n%s", sub, filesUsage)
		}
		return filesChange(dir, sub, rest[0], o)
	}
	return fmt.Errorf("unknown files subcommand %q\n\n%s", sub, filesUsage)
}

func filesRows(dir string) ([]filesFolderRow, error) {
	cfg, err := filesconn.Load(dir)
	if err != nil {
		return nil, err
	}
	var ws []string
	if body, rerr := os.ReadFile(filepath.Join(dir, "workspaces.json")); rerr == nil && len(body) > 0 {
		reg, lerr := workspaces.Load(filepath.Join(dir, "workspaces.json"))
		if lerr == nil {
			for _, w := range reg.List(false) {
				ws = append(ws, w.Path)
			}
		}
	}
	rows := []filesFolderRow{}
	for _, r := range filesconn.Roots(cfg, ws) {
		rows = append(rows, filesFolderRow{Path: r.Path, Write: r.Write, Missing: r.Missing, Kind: r.Kind})
	}
	return rows, nil
}

func filesList(dir string, asJSON bool) error {
	rows, err := filesRows(dir)
	if err != nil {
		return err
	}
	if asJSON {
		b, _ := json.Marshal(map[string]any{"folders": rows})
		fmt.Println(string(b))
		return nil
	}
	if len(rows) == 0 {
		fmt.Println("no folders are shared (add one with: galopin files add PATH)")
		return nil
	}
	w := tabwriter.NewWriter(os.Stdout, 0, 4, 2, ' ', 0)
	fmt.Fprintln(w, "PATH\tACCESS\tNOTE")
	for _, r := range rows {
		access, note := "read", ""
		if r.Write {
			access = "read+write"
		}
		if r.Kind == filesconn.KindWorkspace {
			note = "workspace"
		}
		if r.Missing {
			if note != "" {
				note += ", "
			}
			note += "not found"
		}
		fmt.Fprintf(w, "%s\t%s\t%s\n", r.Path, access, note)
	}
	return w.Flush()
}

func filesChange(dir, sub, raw string, o filesOptions) error {
	if o.write && o.noWr {
		return fmt.Errorf("--write and --no-write conflict")
	}
	if sub == "set" && !o.write && !o.noWr {
		return fmt.Errorf("galopin files set needs --write or --no-write")
	}
	if sub != "add" && sub != "set" && (o.write || o.noWr) {
		return fmt.Errorf("--write and --no-write are for add and set")
	}
	if sub == "add" && o.noWr {
		return fmt.Errorf("--no-write is for set; add shares read-only unless --write is given")
	}
	p, err := filesconn.NormalizePath(raw, sub == "add")
	if err != nil {
		return err
	}
	cfg, err := filesconn.Load(dir)
	if err != nil {
		return err
	}
	switch sub {
	case "add":
		exists := false
		for _, f := range cfg.Folders {
			exists = exists || f.Path == p
		}
		switch {
		case !exists:
			cfg.Add(p, o.write)
		case o.write:
			cfg.SetWrite(p, true)
		default:
			fmt.Printf("%s is already shared\n", p)
			return nil
		}
	case "remove":
		if !cfg.Remove(p) {
			return fmt.Errorf("%s is not shared", p)
		}
	case "set":
		if !cfg.SetWrite(p, o.write) {
			return fmt.Errorf("%s is not shared (add it first)", p)
		}
	}
	if err := filesconn.Save(dir, cfg); err != nil {
		return err
	}
	switch sub {
	case "remove":
		fmt.Printf("stopped sharing %s\n", p)
	default:
		access := "read-only"
		for _, f := range cfg.Folders {
			if f.Path == p && f.Write {
				access = "changes allowed"
			}
		}
		fmt.Printf("sharing %s (%s)\n", p, access)
	}
	return nil
}
