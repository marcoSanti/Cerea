package decide

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"
)

// ReadOnlyCommand reports whether a `bash` ask is provably a plain read inside
// the workspace (ADR 0107, amendment 2026-11-05). It is computed here, on the
// machine, from the command text alone; nothing an agent supplies in metadata
// takes part. The analysis is deliberately narrow: any parse error or anything
// not understood is "not read-only", which only means the ask keeps its normal
// route (a reviewer, or a card).
//
// A bash ask carries the agent's full command line (Request.Command) beside
// opencode's patterns; both are judged and both must pass.
//
// Allowed shape: simple commands joined by `|`, `;`, `&&`, `||` or newlines;
// literal words only (no substitution, variable, brace expansion,
// arithmetic, assignment, subshell, block, function or background job), except
// for the few variables `echo` and `printf` may print and for `*` and `?` in the
// last part of a path, judged by the names they match now; no redirect except to or
// from /dev/null and between stdout and stderr; every program on a fixed list
// with its own argument rules; every path argument, symlinks resolved and judged
// from every directory a `cd` may have led to, clear of the Protected lists.
// A path whose content is read is inside the workspace or a safe directory (git:
// the workspace only). A command that only lists names (`ls`, `stat`, ...) may
// name a place outside: that is not ReadOnlyCommand but OutsideListing.
func (p Policy) ReadOnlyCommand(r Request) bool {
	ro, _ := p.Reading(r)
	return ro
}

// OutsideListing reports a command that would be ReadOnlyCommand but for at
// least one listing of names outside the workspace and the safe directories.
func (p Policy) OutsideListing(r Request) bool {
	_, out := p.Reading(r)
	return out
}

// Reading is ReadOnlyCommand and OutsideListing from one look; never both.
func (p Policy) Reading(r Request) (readOnly, outsideListing bool) {
	if r.Key != "bash" || r.Workspace == "" || len(r.Patterns) == 0 {
		return false, false
	}
	if ClassOf(p, r) != ClassCommand || p.elsewhere(r) {
		return false, false
	}
	ro := &roCheck{p: p, home: p.Protected.Home}
	ws, err := filepath.EvalSymlinks(r.Workspace)
	if err != nil {
		return false, false
	}
	ro.ws = filepath.Clean(ws)
	ro.noCD = r.Command == "" && len(r.Patterns) > 1
	// The stamp needs the agent's full command line AND every pattern to pass:
	// a pattern can omit a redirect or a background job the line has (audit H1).
	for _, cmd := range r.commandTexts() {
		ro.dirs = []string{ro.ws}
		if !ro.script(cmd) {
			return false, false
		}
	}
	if ro.outside {
		return false, !p.Deny[ClassOutside]
	}
	return true, false
}

type roCheck struct {
	p        Policy
	home, ws string
	// dirs is every directory the command may be in by now: a cd only adds to it,
	// since it may fail or not run.
	dirs []string
	// outside is set by a listing of a place outside.
	outside bool
	// noCD: the command came in pieces, so where a cd leads the next is not known.
	noCD bool
	// matches is how many names wildcards have stood for.
	matches int
}

func (ro *roCheck) script(src string) bool {
	if strings.TrimSpace(src) == "" || strings.ContainsRune(src, 0) {
		return false
	}
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(src), "")
	if err != nil || len(f.Stmts) == 0 || len(f.Stmts) > 200 {
		return false // a line this long is not worth vouching for
	}
	for _, st := range f.Stmts {
		if !ro.stmt(st) {
			return false
		}
	}
	return true
}

func (ro *roCheck) stmt(st *syntax.Stmt) bool {
	if st == nil || st.Background || st.Coprocess || st.Negated || st.Cmd == nil {
		return false
	}
	for _, rd := range st.Redirs {
		if !okRedirect(rd) {
			return false
		}
	}
	switch c := st.Cmd.(type) {
	case *syntax.CallExpr:
		return ro.call(c)
	case *syntax.BinaryCmd:
		switch c.Op {
		case syntax.AndStmt, syntax.OrStmt, syntax.Pipe:
			return ro.stmt(c.X) && ro.stmt(c.Y)
		}
	}
	return false
}

func okRedirect(rd *syntax.Redirect) bool {
	if rd.Hdoc != nil {
		return false
	}
	fd := ""
	if rd.N != nil {
		fd = rd.N.Value
	}
	w, ok := literal(rd.Word)
	if !ok {
		return false
	}
	switch rd.Op {
	case syntax.RdrOut:
		return (fd == "" || fd == "1" || fd == "2") && w == "/dev/null"
	case syntax.RdrAll:
		return fd == "" && w == "/dev/null"
	case syntax.RdrIn:
		return fd == "" && w == "/dev/null"
	case syntax.DplOut:
		// `>&word` with any other word writes a file
		return (fd == "2" && w == "1") || (fd == "1" && w == "2") || (fd == "" && w == "2")
	}
	return false
}

// literal is the text of a word made only of literal and quoted-literal parts.
// Backslashes are refused outside single quotes, except before ( ) ! which find
// uses; an unquoted glob, brace or `~` anywhere but a leading `~/` is refused,
// because the shell would expand it.
func literal(w *syntax.Word) (string, bool) {
	if w == nil || len(w.Parts) == 0 {
		return "", false
	}
	var sb strings.Builder
	for i, part := range w.Parts {
		switch x := part.(type) {
		case *syntax.Lit:
			v := x.Value
			if strings.ContainsAny(v, "*?[]{}") || strings.ContainsAny(v, "\n") {
				return "", false
			}
			if strings.HasPrefix(v, "~") && i == 0 && !strings.HasPrefix(v, "~/") && v != "~" {
				return "", false
			}
			// zsh reads `=ls` as the path of ls
			if i == 0 && strings.HasPrefix(v, "=") && (len(w.Parts) > 1 || v != "=" && v != "==") {
				return "", false
			}
			if strings.Contains(v, "\\") {
				u, ok := unescape(v)
				if !ok {
					return "", false
				}
				v = u
			}
			sb.WriteString(v)
		case *syntax.SglQuoted:
			if x.Dollar || (i == 0 && strings.HasPrefix(x.Value, "~")) {
				return "", false
			}
			sb.WriteString(x.Value)
		case *syntax.DblQuoted:
			if x.Dollar || (i == 0 && len(x.Parts) > 0 && partHasTilde(x.Parts[0])) {
				return "", false
			}
			for _, q := range x.Parts {
				l, ok := q.(*syntax.Lit)
				if !ok || strings.Contains(l.Value, "\\") {
					return "", false
				}
				sb.WriteString(l.Value)
			}
		default:
			return "", false
		}
	}
	return sb.String(), true
}

func unescape(v string) (string, bool) {
	var sb strings.Builder
	for i := 0; i < len(v); i++ {
		if v[i] != '\\' {
			sb.WriteByte(v[i])
			continue
		}
		if i+1 >= len(v) || !strings.ContainsRune("()!", rune(v[i+1])) {
			return "", false
		}
		i++
		sb.WriteByte(v[i])
	}
	return sb.String(), true
}

// versionWords are the only forms of these that run, one argument each.
var versionWords = map[string]bool{"node --version": true, "node -v": true, "python --version": true, "python -V": true,
	"python3 --version": true, "python3 -V": true, "git --version": true, "docker --version": true,
	"make --version": true, "gcc --version": true}

var commandName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.+-]*$`)

func (ro *roCheck) call(c *syntax.CallExpr) bool {
	if len(c.Assigns) != 0 || len(c.Args) == 0 {
		return false
	}
	words := c.Args[1:]
	// `[` is a glob character to literal(): the one program word taken as written
	prog, ok := "[", bareLit(c.Args[0], "[")
	if !ok {
		prog, ok = literal(c.Args[0])
		if !ok || prog == "" || strings.ContainsAny(prog, "/~[") {
			return false
		}
	}
	switch prog {
	case "echo":
		for _, w := range words {
			if _, _, ok := outputWord(w); !ok {
				return false
			}
		}
		return true
	case "printf":
		return printf(words)
	case "[":
		if len(words) == 0 || !bareLit(words[len(words)-1], "]") {
			return false
		}
		return ro.test(words[:len(words)-1])
	case "test":
		return ro.test(words)
	}
	rest := make([]string, 0, len(words))
	for _, w := range words {
		if s, ok := literal(w); ok {
			rest = append(rest, s)
			continue
		}
		names, ok := ro.wildcard(w)
		if !ok || !takesWildcards[prog] {
			return false
		}
		rest = append(rest, names...)
	}
	// git, in a nested repository, can run code its config names
	if prog == "git" && !(len(ro.dirs) == 1 && ro.dirs[0] == ro.ws) {
		return false
	}
	if len(rest) == 1 && versionWords[prog+" "+rest[0]] {
		return true
	}
	switch prog {
	case "cat":
		return ro.generic(rest, flagSpec{short: "AbeEnstTuv", long: map[string]int{"show-all": 0, "number-nonblank": 0, "show-ends": 0, "number": 0, "squeeze-blank": 0, "show-tabs": 0, "show-nonprinting": 0}}, false)
	case "head", "tail":
		return ro.headTail(rest)
	case "wc":
		return ro.generic(rest, flagSpec{short: "clmwL", long: map[string]int{"bytes": 0, "chars": 0, "lines": 0, "words": 0, "max-line-length": 0}}, false)
	case "grep":
		return ro.grep(rest)
	case "ls":
		return ro.ls(rest)
	case "df":
		return ro.listing(rest, flagSpec{short: "aBhHiklPT", shortVal: "tx", long: map[string]int{"all": 0, "human-readable": 0, "si": 0,
			"inodes": 0, "local": 0, "portability": 0, "print-type": 0, "total": 0, "type": 1, "exclude-type": 1, "block-size": 1}}, 0)
	case "stat":
		return ro.listing(rest, flagSpec{short: "Lftx", shortVal: "c", long: map[string]int{"format": 1, "printf": 1,
			"dereference": 0, "file-system": 0, "terse": 0}}, 0)
	case "realpath":
		return ro.listing(rest, flagSpec{short: "emszqPL"}, 1)
	case "readlink":
		return ro.listing(rest, flagSpec{short: "femnqsvz"}, 1)
	case "file":
		return ro.generic(rest, flagSpec{short: "bihLN0", long: map[string]int{"brief": 0, "mime": 0, "mime-type": 0,
			"mime-encoding": 0, "dereference": 0, "no-dereference": 0}}, false)
	case "tree":
		// tree takes a flag's value from the next argument even mid-cluster (`-Io x`
		// still has an -o), so a value letter must end its cluster
		s := flagSpec{short: "adfshpugDFiCnrt", shortVal: "LIP", long: map[string]int{"noreport": 0, "dirsfirst": 0}}
		for _, a := range rest {
			if strings.HasPrefix(a, "-") && !strings.HasPrefix(a, "--") {
				if i := strings.IndexAny(a, s.shortVal); i >= 0 && i != len(a)-1 {
					return false
				}
			}
		}
		pos, _, ok := s.parse(rest)
		return ok && ro.walk(pos)
	case "sort":
		return ro.generic(rest, flagSpec{short: "bdfghiMnRrsuVzcCm", shortVal: "kt", long: map[string]int{"reverse": 0, "unique": 0,
			"numeric-sort": 0, "human-numeric-sort": 0, "version-sort": 0, "key": 1, "field-separator": 1}}, false)
	case "uniq":
		// the second file is written; BSD stops reading flags at the first file,
		// so the file must also come last
		pos, _, ok := flagSpec{short: "cdDiuz", shortVal: "fsw"}.parse(rest)
		return ok && (len(pos) == 0 || len(pos) == 1 && rest[len(rest)-1] == pos[0] && ro.paths(pos))
	case "cut":
		return ro.generic(rest, flagSpec{short: "nsz", shortVal: "bcdf", long: map[string]int{"delimiter": 1, "fields": 1,
			"characters": 1, "bytes": 1, "only-delimited": 0, "complement": 0}}, false)
	case "tr":
		pos, _, ok := flagSpec{short: "cCdst"}.parse(rest)
		return ok && (len(pos) == 1 || len(pos) == 2)
	case "nl":
		return ro.generic(rest, flagSpec{short: "p", shortVal: "bnsvw"}, false)
	case "rev", "tac":
		return ro.generic(rest, flagSpec{}, false)
	case "basename", "dirname":
		_, _, ok := flagSpec{short: "az", shortVal: "s"}.parse(rest)
		return ok
	case "cd":
		return ro.cd(rest)
	case "pwd":
		return flagsOnly(rest, "LP")
	case "true", "false", ":", "whoami", "hostname", "nproc", "arch":
		return len(rest) == 0 // `hostname x` sets it
	case "uname":
		return flagsOnly(rest, "asnrvmpio")
	case "id":
		return flagsOnly(rest, "ugGnr")
	case "uptime":
		return flagsOnly(rest, "ps")
	case "free":
		return flagsOnly(rest, "bkmghtw")
	case "date":
		return date(rest)
	case "which":
		pos, _, ok := flagSpec{short: "a"}.parse(rest)
		return ok && commandNames(pos)
	case "type":
		pos, _, ok := flagSpec{short: "atpP"}.parse(rest)
		return ok && commandNames(pos)
	case "command":
		return len(rest) > 1 && (rest[0] == "-v" || rest[0] == "-V") && commandNames(rest[1:])
	case "du":
		// not -L or -H: a followed link leads the walk out
		pos, vals, ok := flagSpec{short: "abchklmsSxP", shortVal: "dB", long: map[string]int{"all": 0, "apparent-size": 0, "bytes": 0,
			"total": 0, "human-readable": 0, "si": 0, "summarize": 0, "max-depth": 1, "one-file-system": 0,
			"count-links": 0, "separate-dirs": 0, "block-size": 1}}.parse(rest)
		if vals["s"] != nil || vals["summarize"] != nil {
			return ok && ro.paths(pos) // totals only
		}
		return ok && ro.walk(pos)
	case "ps":
		return ro.ps(rest)
	case "find":
		return ro.find(rest)
	case "sed":
		return ro.sed(rest)
	case "git":
		return ro.git(rest)
	case "docker":
		return ro.docker(rest)
	case "systemctl":
		return ro.systemctl(rest)
	case "journalctl":
		return ro.journalctl(rest)
	}
	return false
}

// takesWildcards are programs whose every argument is judged as a path, once the
// flags are read.
var takesWildcards = map[string]bool{"ls": true, "stat": true, "realpath": true, "readlink": true, "du": true,
	"cat": true, "head": true, "tail": true, "wc": true, "grep": true}

const maxMatches = 500

// wildcard is a word with `*` or `?` in the last part of its path, as every name it
// can stand for, each judged like one the agent wrote. The word itself comes first:
// a shell passes it on when nothing matches, and a flag before it that takes a value
// then takes that and none of the names. Hidden names count: a shell can be set to
// match them. `**`, `^` and `#` are refused: they mean more in some shells.
func (ro *roCheck) wildcard(w *syntax.Word) ([]string, bool) {
	const star, one = "\uE000", "\uE001" // wildcards, told from quoted characters
	cp := &syntax.Word{Parts: slices.Clone(w.Parts)}
	for i, part := range cp.Parts {
		if l, ok := part.(*syntax.Lit); ok {
			if strings.ContainsAny(l.Value, star+one+"^#") {
				return nil, false
			}
			cp.Parts[i] = &syntax.Lit{Value: strings.NewReplacer("*", star, "?", one).Replace(l.Value)}
		}
	}
	text, ok := literal(cp)
	if !ok {
		return nil, false
	}
	at := strings.LastIndexByte(text, '/') + 1
	folder, last := text[:at], text[at:]
	if strings.ContainsAny(folder, star+one) || !strings.ContainsAny(last, star+one) || strings.Contains(last, star+star) || strings.HasPrefix(text, "-") || strings.HasPrefix(last, ".") {
		return nil, false
	}
	// wider than any shell matches: letter case aside, and a `?` counts bytes in some
	re, err := regexp.Compile("(?is)^" + strings.NewReplacer(star, ".*", one, ".*").Replace(regexp.QuoteMeta(last)) + "$")
	if err != nil {
		return nil, false
	}
	names := []string{strings.NewReplacer(star, "*", one, "?").Replace(text)}
	for _, dir := range ro.dirs {
		in := folder
		if in == "" {
			in = "."
		}
		real, _, ok := ro.look(dir, in)
		if !ok {
			return nil, false
		}
		entries, err := os.ReadDir(real)
		if err != nil && !os.IsNotExist(err) {
			return nil, false
		}
		for _, e := range entries {
			n := e.Name()
			if !re.MatchString(n) {
				continue
			}
			// a name that would be read as a flag
			if folder == "" && strings.HasPrefix(n, "-") || ro.matches >= maxMatches {
				return nil, false
			}
			ro.matches++
			names = append(names, folder+n)
		}
	}
	return names, true
}

// flagSpec is what a program accepts: boolean short letters, short letters that
// take a value, and long flags (0 boolean, 1 takes a value either way, 2 takes
// one only as --name=value). Anything not named is refused.
type flagSpec struct {
	short, shortVal string
	long            map[string]int
}

// parse walks args. Non-flag arguments are returned in order (a value taken by
// a flag is not among them); ok is false on any flag the spec does not name.
// vals has every flag given, keyed by name, with the values it took ("" for none).
func (s flagSpec) parse(args []string) (pos []string, vals map[string][]string, ok bool) {
	vals = map[string][]string{}
	// BSD programs read no flag after a file: a flag's value there would be a file
	late := func(v string) bool { return len(pos) > 0 && strings.ContainsAny(v, "/~") }
	for i := 0; i < len(args); i++ {
		a := args[i]
		switch {
		case a == "--":
			return append(pos, args[i+1:]...), vals, true
		case strings.HasPrefix(a, "--"):
			name, val, hasVal := strings.Cut(a[2:], "=")
			kind, known := s.long[name]
			if !known {
				return nil, nil, false
			}
			switch {
			case kind == 0 && hasVal:
				return nil, nil, false
			case kind == 1 && !hasVal:
				if i+1 >= len(args) {
					return nil, nil, false
				}
				i++
				if val = args[i]; late(val) {
					return nil, nil, false
				}
			}
			vals[name] = append(vals[name], val)
		case strings.HasPrefix(a, "-") && len(a) > 1:
			for j := 1; j < len(a); j++ {
				c := a[j]
				switch {
				case strings.IndexByte(s.short, c) >= 0:
					vals[string(c)] = append(vals[string(c)], "")
				case strings.IndexByte(s.shortVal, c) >= 0:
					v := a[j+1:]
					if v == "" {
						if i+1 >= len(args) {
							return nil, nil, false
						}
						i++
						if v = args[i]; late(v) {
							return nil, nil, false
						}
					}
					vals[string(c)] = append(vals[string(c)], v)
					j = len(a)
				default:
					return nil, nil, false
				}
			}
		default:
			pos = append(pos, a)
		}
	}
	return pos, vals, true
}

// generic checks a program whose every positional is a path (or, with
// noPaths, a name that is not one).
func (ro *roCheck) generic(args []string, s flagSpec, noPaths bool) bool {
	pos, _, ok := s.parse(args)
	if !ok {
		return false
	}
	return noPaths || ro.paths(pos)
}

var (
	lineCount = regexp.MustCompile(`^-[0-9]+$`)
	countWord = regexp.MustCompile(`^[+-]?[0-9]+[bkKMGT]?B?$`)
)

// headTail takes `-20` as a whole word only: in `-5c FILE` the c is a unit, and
// FILE is no value of it. `+1f` is an old way to follow.
func (ro *roCheck) headTail(args []string) bool {
	var rest []string
	for i, a := range args {
		counted := i > 0 && slices.Contains([]string{"-n", "-c", "--lines", "--bytes"}, args[i-1])
		if lineCount.MatchString(a) && !counted {
			continue
		}
		rest = append(rest, a)
	}
	pos, vals, ok := flagSpec{short: "qvz", shortVal: "nc", long: map[string]int{"lines": 1, "bytes": 1, "quiet": 0,
		"silent": 0, "verbose": 0, "zero-terminated": 0}}.parse(rest)
	if !ok || slices.ContainsFunc(pos, func(a string) bool { return strings.HasPrefix(a, "+") }) {
		return false
	}
	for _, k := range []string{"n", "c", "lines", "bytes"} {
		if slices.ContainsFunc(vals[k], func(v string) bool { return !countWord.MatchString(v) }) {
			return false
		}
	}
	return ro.paths(pos)
}

func (ro *roCheck) grep(args []string) bool {
	s := flagSpec{short: "iIvwxcLlnHhbosqaEFGPTzZUV0123456789", shortVal: "emABC", long: map[string]int{
		"ignore-case": 0, "no-ignore-case": 0, "invert-match": 0, "word-regexp": 0, "line-regexp": 0, "count": 0,
		"files-with-matches": 0, "files-without-match": 0, "line-number": 0, "with-filename": 0, "no-filename": 0,
		"only-matching": 0, "quiet": 0, "silent": 0, "no-messages": 0, "text": 0, "extended-regexp": 0,
		"fixed-strings": 0, "basic-regexp": 0, "perl-regexp": 0, "null": 0, "initial-tab": 0, "byte-offset": 0,
		"null-data": 0, "line-buffered": 0, "max-count": 1, "after-context": 1, "before-context": 1, "context": 1,
		"regexp": 1, "color": 2, "colour": 2, "binary": 0}}
	pos, vals, ok := s.parse(args)
	if !ok {
		return false
	}
	if len(vals["e"]) == 0 && len(vals["regexp"]) == 0 {
		if len(pos) == 0 {
			return false
		}
		pos = pos[1:]
	}
	return ro.paths(pos)
}

var psWord = regexp.MustCompile(`^[A-Za-z0-9,._=:%-]+$`)

// ps refuses what may print the processes' environments: `e` in a BSD-style word,
// `-E`, and `e` beside `x`, since procps reads `-auxe` the BSD way.
func (ro *roCheck) ps(args []string) bool {
	letters, bsd := "", false
	for i, a := range args {
		if a == "--" || strings.Contains(strings.ToLower(a), "env") || !psWord.MatchString(strings.TrimLeft(a, "-")) {
			return false
		}
		switch {
		case strings.HasPrefix(a, "--"):
		case strings.HasPrefix(a, "-"):
			// what follows an o is its list of columns
			cluster, _, _ := strings.Cut(a[1:], "o")
			letters += cluster
		default:
			columns := i > 0 && psColumns.MatchString(args[i-1]) && strings.ContainsAny(a, ",=")
			if strings.ContainsAny(a, "eE") && !columns {
				return false
			}
			bsd = bsd || strings.Trim(a, "aux") == ""
		}
	}
	return !strings.Contains(letters, "E") &&
		!(strings.Contains(letters, "e") && (bsd || strings.Contains(letters, "x")))
}

var psColumns = regexp.MustCompile(`^-[A-Za-z]*o$`)

var findZero = map[string]bool{"-print": true, "-print0": true, "-empty": true, "-prune": true, "-a": true, "-o": true,
	"-and": true, "-or": true, "-not": true, "!": true, "(": true, ")": true, "-true": true, "-false": true,
	"-readable": true, "-writable": true, "-executable": true, "-ls": true, "-depth": true, "-xdev": true, "-mount": true}
var findVal = map[string]bool{"-name": true, "-iname": true, "-path": true, "-ipath": true, "-wholename": true,
	"-lname": true, "-ilname": true, "-type": true, "-maxdepth": true, "-mindepth": true, "-mtime": true,
	"-atime": true, "-ctime": true, "-mmin": true, "-amin": true, "-cmin": true, "-size": true, "-user": true,
	"-group": true, "-perm": true, "-regex": true, "-iregex": true, "-links": true, "-inum": true, "-uid": true,
	"-gid": true}

func (ro *roCheck) find(args []string) bool {
	i := 0
	var starts []string
	for ; i < len(args); i++ {
		a := args[i]
		if strings.HasPrefix(a, "-") || a == "(" || a == "!" || a == ")" {
			break
		}
		starts = append(starts, a)
	}
	if !ro.walk(starts) {
		return false
	}
	for ; i < len(args); i++ {
		a := args[i]
		switch {
		case findZero[a]:
		case findVal[a]:
			i++
			if i >= len(args) {
				return false
			}
		case a == "-newer" || a == "-samefile":
			i++
			if i >= len(args) || !ro.paths(args[i:i+1]) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

var sedAddr = regexp.MustCompile(`^(\d+|\$)(,(\d+|\$))?!?`)

func (ro *roCheck) sed(args []string) bool {
	s := flagSpec{short: "nEsrz", shortVal: "e", long: map[string]int{"quiet": 0, "silent": 0, "regexp-extended": 0,
		"separate": 0, "null-data": 0, "expression": 1}}
	pos, vals, ok := s.parse(args)
	if !ok {
		return false
	}
	scripts := append(append([]string{}, vals["e"]...), vals["expression"]...)
	// BSD reads no flag after the first file: a script there would not be the script
	if len(scripts) > 0 && !slices.Equal(args[len(args)-len(pos):], pos) {
		return false
	}
	if len(scripts) == 0 {
		if len(pos) == 0 {
			return false
		}
		scripts, pos = pos[:1], pos[1:]
	}
	for _, sc := range scripts {
		if !safeSed(sc) {
			return false
		}
	}
	return ro.paths(pos)
}

// safeSed accepts only `p`, `d`, `q`, `=` and `s///` with the flags g p i I and
// digits, each with an optional line or regexp address, separated by `;`: no
// w, e, r or any other command that writes a file or runs something.
func safeSed(sc string) bool {
	i := 0
	for {
		for i < len(sc) && (sc[i] == ' ' || sc[i] == ';') {
			i++
		}
		if i >= len(sc) {
			return true
		}
		if m := sedAddr.FindString(sc[i:]); m != "" {
			i += len(m)
		} else if sc[i] == '/' {
			j := closingPattern(sc, i+1, '/')
			if j < 0 {
				return false
			}
			i = j + 1
			if i < len(sc) && sc[i] == '!' {
				i++
			}
		}
		for i < len(sc) && sc[i] == ' ' {
			i++
		}
		if i >= len(sc) {
			return false
		}
		switch sc[i] {
		case 'p', 'd', 'q', '=':
			i++
		case 's':
			if i+1 >= len(sc) {
				return false
			}
			d := sc[i+1]
			if d == '\\' || d == '\n' || d == ';' || d == ' ' || (d >= '0' && d <= '9') || (d|0x20 >= 'a' && d|0x20 <= 'z') {
				return false
			}
			j := closingPattern(sc, i+2, d)
			if j < 0 {
				return false
			}
			k := closing(sc, j+1, d)
			if k < 0 {
				return false
			}
			i = k + 1
			for i < len(sc) && strings.IndexByte("gpiI0123456789", sc[i]) >= 0 {
				i++
			}
		default:
			return false
		}
		if i < len(sc) && sc[i] != ';' && sc[i] != ' ' {
			return false
		}
	}
}

// closingPattern is closing for a regular expression, -1 too when d is inside
// brackets: seds differ on whether it ends the expression there.
func closingPattern(s string, from int, d byte) int {
	end := closing(s, from, d)
	for i := from; i < end; i++ {
		switch s[i] {
		case '\\':
			i++
		case '[':
			j := i + 1
			if j < end && s[j] == '^' {
				j++
			}
			if j < end && s[j] == ']' {
				j++
			}
			n := strings.IndexByte(s[min(j, end):end], ']')
			if n < 0 {
				return -1
			}
			i = j + n
		}
	}
	return end
}

// closing is the index of the next unescaped d at or after from, or -1.
func closing(s string, from int, d byte) int {
	for i := from; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case d:
			return i
		}
	}
	return -1
}

var gitDeny = []string{"--output", "-o", "--ext-diff", "--exec-path", "-c", "-C", "--no-index", "--paginate",
	"--open-files-in-pager", "-O", "--git-dir", "--work-tree", "--config-env", "--upload-pack", "--exec",
	"--namespace", "--super-prefix", "--textconv", "--ext"}

// printsPatch reports whether a git log flag makes it print file contents.
func printsPatch(a string) bool {
	switch {
	case strings.HasPrefix(a, "--"):
		switch strings.SplitN(a, "=", 2)[0] {
		case "--patch", "--patch-with-stat", "--patch-with-raw", "--cc", "--combined", "--full-diff", "--diff-merges", "--remerge-diff", "--textconv",
			"--unified", "--binary", "--dd":
			return true
		}
		return false
	}
	return strings.ContainsAny(a[1:], "pucmUL") && !strings.ContainsAny(a[1:2], "0123456789")
}

func (ro *roCheck) git(args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch args[0] {
	case "status", "log", "diff", "show":
	case "branch":
		// flags only: a name would create a branch
		for _, a := range args[1:] {
			if !gitBranchFlags[a] {
				return false
			}
		}
		return true
	case "rev-parse":
		for _, a := range args[1:] {
			n, short := strings.CutPrefix(a, "--short=")
			if !gitRevParseFlags[a] && !(short && digits.MatchString(n)) && !gitRev.MatchString(a) {
				return false
			}
		}
		return true
	case "ls-files":
		pos, _, ok := flagSpec{short: "comds", long: map[string]int{"cached": 0, "others": 0, "modified": 0, "deleted": 0,
			"stage": 0, "exclude-standard": 0}}.parse(args[1:])
		// `:/` and its kind reach the whole repository
		return ok && !slices.ContainsFunc(pos, func(a string) bool { return strings.HasPrefix(a, ":") }) && ro.gitPaths(pos)
	default:
		return false
	}
	afterDD := false
	for _, a := range args[1:] {
		if a == "--" {
			afterDD = true
			continue
		}
		if afterDD {
			if !ro.gitPaths([]string{a}) {
				return false
			}
			continue
		}
		if strings.HasPrefix(a, "-") {
			if args[0] == "log" && printsPatch(a) {
				return false // a patch prints committed file contents
			}
			for _, d := range gitDeny {
				if strings.HasPrefix(d, "--") && strings.HasPrefix(a, d) {
					return false
				}
				if !strings.HasPrefix(d, "--") && strings.HasPrefix(a, d) {
					return false
				}
			}
			continue
		}
		// a revision or a path: check it as a path when it looks like one or exists
		// REV:path names an object in the repository, and printing it prints a
		// committed file: its path half must not be a secret one (audit L1).
		if _, path, isObj := strings.Cut(a, ":"); isObj && !ro.exists(a) {
			if path != "" && !ro.objectPathOK(path) {
				return false
			}
			continue
		}
		if strings.ContainsAny(a, "/~") || strings.HasPrefix(a, ".") || ro.exists(a) {
			if !ro.gitPaths([]string{a}) {
				return false
			}
		}
	}
	return true
}

var gitBranchFlags = map[string]bool{"-a": true, "-r": true, "-v": true, "-vv": true, "--all": true, "--remotes": true,
	"--verbose": true, "--show-current": true, "--list": true}

var gitRevParseFlags = map[string]bool{"--show-toplevel": true, "--show-prefix": true, "--show-cdup": true, "--git-dir": true,
	"--abbrev-ref": true, "--short": true, "--verify": true, "-q": true, "--is-inside-work-tree": true, "--is-bare-repository": true}

var (
	gitRev = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_./@^~-]*$`)
	digits = regexp.MustCompile(`^[0-9]+$`)
)

// objectPathOK reports whether the path half of a REV:path object name is not a
// secret file: an env file, or a path under a credential store or galopin's own.
func (ro *roCheck) objectPathOK(path string) bool {
	if isSensitive(path) {
		return false
	}
	rq := Request{Key: "read", Patterns: []string{ro.abs(path)}, Workspace: ro.ws}
	if _, hit := ro.p.Protected.strict().SecretHit(rq); hit {
		return false
	}
	_, hit := ro.p.Protected.strict().OwnHit(rq)
	return !hit
}

func (ro *roCheck) exists(a string) bool {
	_, err := os.Lstat(ro.abs(a))
	return err == nil
}

var nameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.@:\\-]*$`)

func names(pos []string) bool {
	for _, p := range pos {
		if !nameRe.MatchString(p) {
			return false
		}
	}
	return true
}

func (ro *roCheck) docker(args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch args[0] {
	case "ps":
		pos, _, ok := flagSpec{short: "aqls", shortVal: "nf", long: map[string]int{"all": 0, "quiet": 0, "latest": 0, "last": 1,
			"no-trunc": 0, "size": 0, "filter": 1, "format": 1}}.parse(args[1:])
		return ok && len(pos) == 0
	case "logs":
		pos, _, ok := flagSpec{short: "t", shortVal: "n", long: map[string]int{"tail": 1, "since": 1, "until": 1,
			"timestamps": 0, "details": 0}}.parse(args[1:])
		return ok && len(pos) > 0 && names(pos)
	case "compose":
		if len(args) < 2 {
			return false
		}
		switch args[1] {
		case "ps":
			pos, _, ok := flagSpec{short: "aq", long: map[string]int{"all": 0, "quiet": 0, "services": 0, "status": 1,
				"format": 1, "filter": 1, "no-trunc": 0}}.parse(args[2:])
			return ok && names(pos)
		case "logs":
			pos, _, ok := flagSpec{short: "t", shortVal: "n", long: map[string]int{"tail": 1, "since": 1, "until": 1,
				"timestamps": 0, "no-color": 0, "no-log-prefix": 0}}.parse(args[2:])
			return ok && names(pos)
		}
	}
	return false
}

func (ro *roCheck) systemctl(args []string) bool {
	if len(args) == 0 || args[0] != "status" {
		return false
	}
	pos, _, ok := flagSpec{short: "ln", shortVal: "", long: map[string]int{"full": 0, "no-pager": 0, "user": 0, "system": 0,
		"lines": 1}}.parse(args[1:])
	return ok && names(pos)
}

var fieldRe = regexp.MustCompile(`^[A-Z_][A-Z0-9_]*=[^\s]*$`)

var journalLines = regexp.MustCompile(`^(all|\+?[0-9]+)$`)

func (ro *roCheck) journalctl(args []string) bool {
	pos, vals, ok := flagSpec{short: "rxkbqeaS", shortVal: "unpoStUgtn", long: map[string]int{
		"unit": 1, "user-unit": 1, "lines": 1, "priority": 1, "output": 1, "since": 1, "until": 1, "grep": 1,
		"identifier": 1, "reverse": 0, "no-pager": 0, "boot": 2, "dmesg": 0, "utc": 0, "quiet": 0, "no-hostname": 0,
		"user": 0, "system": 0, "all": 0, "catalog": 0, "pager-end": 0, "case-sensitive": 2, "output-fields": 1}}.parse(args)
	if !ok {
		return false
	}
	// the count is optional: any other word after -n is read for itself (`-n -f`)
	for _, v := range append(vals["n"], vals["lines"]...) {
		if !journalLines.MatchString(v) {
			return false
		}
	}
	for _, p := range pos {
		if !fieldRe.MatchString(p) {
			return false
		}
	}
	return true
}

// absFrom is a path argument made absolute against dir, its `..` left in for resolve.
func (ro *roCheck) absFrom(dir, a string) string {
	switch {
	case a == "~" && ro.home != "":
		return ro.home
	case strings.HasPrefix(a, "~/") && ro.home != "":
		return joinRaw(ro.home, a[2:])
	}
	return joinRaw(dir, a)
}

// abs is absFrom the workspace: for git, which only runs there.
func (ro *roCheck) abs(a string) string { return ro.absFrom(ro.ws, a) }

// notPlain reports a place that means something else to the process asking
// (galopin's own /proc/self is not the command's), or that asks another machine.
func notPlain(path string) bool {
	switch path {
	case "/dev/stdin", "/dev/stdout", "/dev/stderr":
		return true
	}
	return under("/proc", path) || under("/sys", path) || under("/dev/fd", path) ||
		under("/net", path) || under("/Network", path)
}

// look resolves one path as named from dir: where it leads, and whether that is
// inside the workspace. ok is false for a protected or unknowable one.
func (ro *roCheck) look(dir, a string) (real string, inWS, ok bool) {
	if a == "" || strings.HasPrefix(a, "~") && ro.home == "" {
		return "", false, false
	}
	abs := ro.absFrom(dir, a)
	real, ok = resolve(abs, func(step string) bool { return !notPlain(step) })
	if !ok || isSensitive(real) || isSensitive(a) {
		return "", false, false
	}
	rq := Request{Key: "read", Patterns: []string{real, abs}, Workspace: ro.ws}
	if _, hit := ro.p.Protected.strict().SecretHit(rq); hit {
		return "", false, false
	}
	if _, hit := ro.p.Protected.strict().OwnHit(rq); hit {
		return "", false, false
	}
	return real, under(ro.ws, real), true
}

func (ro *roCheck) safe(dir, a string) bool {
	return slices.ContainsFunc(ro.p.SafeDirs, func(d string) bool { return underReal(d, ro.absFrom(dir, a)) })
}

// paths: every argument whose content is read that is not "-" (stdin) resolves,
// from every directory, inside the workspace or a safe directory and clear of
// the secret and own lists.
func (ro *roCheck) paths(pos []string) bool {
	for _, a := range pos {
		if a == "-" {
			continue
		}
		for _, dir := range ro.dirs {
			real, inWS, ok := ro.look(dir, a)
			if !ok || !inWS && !ro.safe(dir, a) {
				return false
			}
			// a pipe or a device can block for ever
			if fi, err := os.Stat(real); err == nil && !fi.Mode().IsRegular() && !fi.IsDir() {
				return false
			}
		}
	}
	return true
}

// gitPaths is paths without the safe directories.
func (ro *roCheck) gitPaths(pos []string) bool {
	for _, a := range pos {
		if a == "-" {
			continue
		}
		if _, inWS, ok := ro.look(ro.ws, a); !ok || !inWS {
			return false
		}
	}
	return true
}

// listed: arguments of which only the name and attributes are shown may be
// anywhere unprotected; a place outside marks the command.
func (ro *roCheck) listed(pos []string) bool {
	for _, a := range pos {
		for _, dir := range ro.dirs {
			real, inWS, ok := ro.look(dir, a)
			if !ok {
				return false
			}
			if inWS || ro.safe(dir, a) {
				continue
			}
			abs := filepath.Clean(ro.absFrom(dir, a))
			if strings.HasPrefix(a, "//") || under("/dev", real) && real != "/dev/null" || under("/dev", abs) && abs != "/dev/null" {
				return false
			}
			ro.outside = true
		}
	}
	return true
}

// listing checks a program whose positionals, at least min, are only listed.
func (ro *roCheck) listing(args []string, s flagSpec, min int) bool {
	pos, _, ok := s.parse(args)
	return ok && len(pos) >= min && ro.listed(pos)
}

// walk is paths for a program that names everything below them, `.` by default: no
// protected folder may be there.
func (ro *roCheck) walk(pos []string) bool {
	if len(pos) == 0 {
		pos = []string{"."}
	}
	if !ro.paths(pos) {
		return false
	}
	pr := ro.p.Protected
	for _, a := range pos {
		for _, dir := range ro.dirs {
			real, _, _ := ro.look(dir, a)
			for _, d := range slices.Concat(pr.OwnDirs, pr.SecretDirs) {
				if _, err := os.Lstat(d); err == nil && under(pr.cmp(real), pr.cmp(d)) {
					return false
				}
			}
		}
	}
	return true
}

// ls lists, except recursively: a walk names everything below, protected folders
// included, so it stays in the workspace and safe directories.
func (ro *roCheck) ls(args []string) bool {
	pos, vals, ok := flagSpec{short: "aAbBcCdDfFgGhHiklLmnNopqQrRsStuUvxXZ1", long: map[string]int{
		"all": 0, "almost-all": 0, "human-readable": 0, "si": 0, "classify": 0, "directory": 0, "reverse": 0,
		"size": 0, "inode": 0, "numeric-uid-gid": 0, "group-directories-first": 0, "literal": 0, "full-time": 0,
		"dereference": 0, "recursive": 0, "color": 2, "sort": 1, "time": 1, "format": 1}}.parse(args)
	if !ok {
		return false
	}
	if vals["R"] == nil && vals["recursive"] == nil {
		return ro.listed(pos)
	}
	if vals["L"] != nil || vals["H"] != nil || vals["dereference"] != nil {
		return false // following links leaves the walk's folder
	}
	return ro.walk(pos)
}

// cd takes a folder of the workspace, written so that CDPATH plays no part, and
// adds it to the directories later paths are judged from.
func (ro *roCheck) cd(args []string) bool {
	if len(args) > 0 && args[0] == "--" {
		args = args[1:]
	}
	if len(args) != 1 || ro.noCD {
		return false
	}
	a := args[0]
	if !(filepath.IsAbs(a) || a == "~" || strings.HasPrefix(a, "~/") || a == "." || strings.HasPrefix(a, "./")) ||
		slices.Contains(strings.Split(filepath.ToSlash(a), "/"), "..") {
		return false
	}
	var add []string
	for _, dir := range ro.dirs {
		real, inWS, ok := ro.look(dir, a)
		if !ok || !inWS {
			return false
		}
		add = append(add, real)
	}
	for _, d := range add {
		if !slices.Contains(ro.dirs, d) {
			ro.dirs = append(ro.dirs, d)
		}
	}
	return len(ro.dirs) <= 16
}

// flagsOnly accepts nothing but clusters of the given letters.
func flagsOnly(args []string, letters string) bool {
	pos, _, ok := flagSpec{short: letters}.parse(args)
	return ok && len(pos) == 0
}

func commandNames(pos []string) bool {
	return len(pos) > 0 && !slices.ContainsFunc(pos, func(a string) bool { return !commandName.MatchString(a) })
}

var dateFlag = regexp.MustCompile(`^(-[uR]+|-[uR]*I(date|hours|minutes|seconds|ns)?|--utc|--iso-8601(=.*)?|--rfc-3339=.*)$`)

// date prints; any other word would set the clock.
func date(args []string) bool {
	formats := 0
	for _, a := range args {
		switch {
		case strings.HasPrefix(a, "+"):
			formats++
		case !dateFlag.MatchString(a):
			return false
		}
	}
	return formats <= 1
}

// bareLit reports a word that is exactly s, unquoted.
func bareLit(w *syntax.Word, s string) bool {
	if w == nil || len(w.Parts) != 1 {
		return false
	}
	l, ok := w.Parts[0].(*syntax.Lit)
	return ok && l.Value == s
}

// outputWord is a word that is only printed: quoted and unquoted text, and the
// few variables below. text is the literal text with quoting removed; expands
// says a variable is in it.
func outputWord(w *syntax.Word) (text string, expands, ok bool) {
	if w == nil || len(w.Parts) == 0 {
		return "", false, false
	}
	var sb strings.Builder
	for i, part := range w.Parts {
		switch x := part.(type) {
		case *syntax.Lit:
			v := x.Value
			if i == 0 && strings.HasPrefix(v, "~") {
				return "", false, false
			}
			for j := 0; j < len(v); j++ {
				c := v[j]
				if c == '\\' && j+1 < len(v) {
					j++
					c = v[j]
				} else if strings.IndexByte("*?[]{}\n", c) >= 0 {
					return "", false, false
				}
				sb.WriteByte(c)
			}
		case *syntax.SglQuoted:
			if x.Dollar {
				return "", false, false
			}
			sb.WriteString(x.Value)
		case *syntax.DblQuoted:
			if x.Dollar {
				return "", false, false
			}
			shortVar := false
			for _, q := range x.Parts {
				switch y := q.(type) {
				case *syntax.Lit:
					// zsh reads `"$a[…]"` as a subscript, and evaluates it
					if shortVar && strings.HasPrefix(y.Value, "[") {
						return "", false, false
					}
					shortVar = false
					v := y.Value
					for j := 0; j < len(v); j++ {
						if v[j] == '\\' && j+1 < len(v) && strings.IndexByte("$`\"\\", v[j+1]) >= 0 {
							j++
						}
						sb.WriteByte(v[j])
					}
				case *syntax.ParamExp:
					if !okParam(y) {
						return "", false, false
					}
					expands, shortVar = true, y.Short
				default:
					return "", false, false
				}
			}
		case *syntax.ParamExp:
			if !okParam(x) {
				return "", false, false
			}
			expands = true
		default:
			return "", false, false
		}
	}
	return sb.String(), expands, true
}

// okParam accepts $?, $PWD, $HOME, $USER and ${PIPESTATUS[N]}, with no operator.
func okParam(x *syntax.ParamExp) bool {
	if x.Excl || x.Length || x.Width || x.Param == nil || x.Slice != nil || x.Repl != nil || x.Names != 0 || x.Exp != nil {
		return false
	}
	switch x.Param.Value {
	case "?", "PWD", "HOME", "USER":
		return x.Index == nil
	case "PIPESTATUS":
		if x.Index == nil || x.Short {
			return false
		}
		w, ok := x.Index.(*syntax.Word)
		if !ok || len(w.Parts) != 1 {
			return false
		}
		l, ok := w.Parts[0].(*syntax.Lit)
		return ok && (l.Value == "@" || digits.MatchString(l.Value))
	}
	return false
}

// statusWord is `$?`, bare or quoted.
func statusWord(w *syntax.Word) bool {
	if w == nil || len(w.Parts) != 1 {
		return false
	}
	part := w.Parts[0]
	if q, ok := part.(*syntax.DblQuoted); ok && !q.Dollar && len(q.Parts) == 1 {
		part = q.Parts[0]
	}
	x, ok := part.(*syntax.ParamExp)
	return ok && okParam(x) && x.Param.Value == "?"
}

var (
	// %%, %s with a literal width and precision, %d and %i; backslash escapes that
	// cannot turn into a `%` (zsh expands them before it reads the directives)
	printfFormat = regexp.MustCompile(`^([^%\\]|\\[abefnrtv\\"']|%%|%-?[0-9]{0,4}(\.[0-9]{0,4})?s|%[di])*$`)
	printfNumber = regexp.MustCompile(`%[di]`)
	integer      = regexp.MustCompile(`^-?[0-9]+$`)
)

// printf prints too, but -v assigns a variable, as %n does, and zsh evaluates
// what %d is given.
func printf(words []*syntax.Word) bool {
	dashes := false
	if len(words) > 0 {
		if t, expands, ok := outputWord(words[0]); ok && !expands && t == "--" {
			words, dashes = words[1:], true
		}
	}
	if len(words) == 0 {
		return false
	}
	format, expands, ok := outputWord(words[0])
	if !ok || expands || !dashes && strings.HasPrefix(format, "-") || !printfFormat.MatchString(format) {
		return false
	}
	// `%%d` is text
	numeric := printfNumber.MatchString(strings.ReplaceAll(format, "%%", ""))
	for _, w := range words[1:] {
		t, expands, ok := outputWord(w)
		if !ok || numeric && !statusWord(w) && (expands || !integer.MatchString(t)) {
			return false
		}
	}
	return true
}

var testFileOps = map[string]bool{"-e": true, "-f": true, "-d": true, "-L": true, "-h": true, "-r": true, "-w": true, "-x": true,
	"-s": true, "-S": true, "-p": true, "-b": true, "-c": true, "-g": true, "-u": true, "-k": true, "-O": true, "-G": true}

var testBinary = map[string]bool{"=": true, "==": true, "!=": true, "-nt": true, "-ot": true, "-ef": true,
	"-eq": true, "-ne": true, "-lt": true, "-le": true, "-gt": true, "-ge": true}

// test takes one unary or binary form, with an optional leading `!`.
func (ro *roCheck) test(words []*syntax.Word) bool {
	args := make([]string, len(words))
	for i, w := range words {
		s, ok := literal(w)
		if statusWord(w) {
			s, ok = "$?", true
		}
		if !ok {
			return false
		}
		args[i] = s
	}
	// `test ! = x` compares; a `!` before a whole form negates it
	if (len(args) == 4 || len(args) == 3 && !testBinary[args[1]]) && args[0] == "!" {
		args, words = args[1:], words[1:]
	}
	switch len(args) {
	case 2:
		if args[0] != "-z" && args[0] != "-n" && !testFileOps[args[0]] {
			return false
		}
		if statusWord(words[1]) {
			return false
		}
		return !testFileOps[args[0]] || ro.listed(args[1:])
	case 3:
		a, op, b := args[0], args[1], args[2]
		if !testBinary[op] {
			return false
		}
		switch op {
		case "-eq", "-ne", "-lt", "-le", "-gt", "-ge":
			return (statusWord(words[0]) || integer.MatchString(a)) && (statusWord(words[2]) || integer.MatchString(b))
		}
		if statusWord(words[0]) || statusWord(words[2]) {
			return false
		}
		switch op {
		case "-nt", "-ot", "-ef":
			return ro.listed([]string{a, b})
		}
		return true
	}
	return false
}

// joinRaw is p taken from dir with `..` left in: tidying it as text would take a
// `..` after a link from the link's own folder.
func joinRaw(dir, p string) string {
	if filepath.IsAbs(p) || dir == "" {
		return p
	}
	return strings.TrimSuffix(dir, string(filepath.Separator)) + string(filepath.Separator) + p
}

// resolve is where p leads, one component at a time, so that `..` leaves the
// folder a link led to. What does not exist yet is appended, so a path (or a link
// to nothing) is judged by where a write would land.
// visit, when given, sees every step (link hops included) and can refuse.
func resolve(p string, visit ...func(string) bool) (string, bool) {
	sep := string(filepath.Separator)
	done := filepath.VolumeName(p)
	rest := filepath.ToSlash(p[len(done):])
	if strings.HasPrefix(rest, "/") {
		done += sep
	}
	todo := strings.Split(rest, "/")
	for hops := 0; len(todo) > 0; {
		c := todo[0]
		todo = todo[1:]
		next := filepath.Join(done, c)
		if len(visit) > 0 && !visit[0](next) {
			return "", false
		}
		if c == "" || c == "." || c == ".." {
			done = next
			continue
		}
		fi, err := os.Lstat(next)
		switch {
		case err != nil && !os.IsNotExist(err):
			return "", false
		case err != nil || fi.Mode()&os.ModeSymlink == 0:
			done = next
		default:
			to, err := os.Readlink(next)
			if hops++; err != nil || hops > 40 {
				return "", false
			}
			vol := filepath.VolumeName(to)
			to = filepath.ToSlash(to[len(vol):])
			if vol != "" || strings.HasPrefix(to, "/") {
				if vol == "" {
					vol = filepath.VolumeName(done)
				}
				done = vol + sep
			}
			todo = append(strings.Split(to, "/"), todo...)
		}
	}
	// no links or `..` are left: this only gives the existing part its true name
	// (Windows short names)
	tail := ""
	for cur := done; ; cur = filepath.Dir(cur) {
		if real, err := filepath.EvalSymlinks(cur); err == nil {
			return filepath.Join(real, tail), true
		}
		if cur == filepath.Dir(cur) {
			return done, true
		}
		tail = filepath.Join(filepath.Base(cur), tail)
	}
}

func partHasTilde(n syntax.WordPart) bool {
	l, ok := n.(*syntax.Lit)
	return ok && strings.HasPrefix(l.Value, "~")
}
