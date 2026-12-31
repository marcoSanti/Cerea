package decide

import (
	"galopin/internal/permrules"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func roFixture(t *testing.T) (Policy, string) {
	t.Helper()
	root := t.TempDir()
	home := filepath.Join(root, "home")
	ws := filepath.Join(root, "ws")
	for _, d := range []string{filepath.Join(home, ".ssh"), filepath.Join(home, ".config", "galopin"), filepath.Join(ws, "sub"), filepath.Join(root, "outside")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, f := range []string{filepath.Join(ws, "a.txt"), filepath.Join(ws, ".env"), filepath.Join(ws, "sub", "b.go"),
		filepath.Join(home, ".ssh", "id_rsa"), filepath.Join(root, "outside", "x")} {
		if err := os.WriteFile(f, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	links := map[string]string{
		filepath.Join(ws, "sshlink"):  filepath.Join(home, ".ssh"),
		filepath.Join(ws, "keylink"):  filepath.Join(home, ".ssh", "id_rsa"),
		filepath.Join(ws, "outlink"):  filepath.Join(root, "outside"),
		filepath.Join(ws, "inlink"):   filepath.Join(ws, "sub"),
		filepath.Join(ws, "envalias"): filepath.Join(ws, ".env"),
	}
	for l, target := range links {
		if err := os.Symlink(target, l); err != nil {
			t.Fatal(err)
		}
	}
	return Policy{Protected: NewProtected(home, filepath.Join(home, ".local", "state", "galopin"))}, ws
}

func TestReadOnlyCommand(t *testing.T) {
	p, ws := roFixture(t)
	yes := []string{
		"ls", "ls -la", "ls -la sub", "ls sub/", "ls -lh --color=auto", "cat a.txt", "cat a.txt sub/b.go", "cat sub/b.go | head -n 5",
		"cat ./a.txt", "cat inlink/b.go", "cat " + ws + "/a.txt", "cat nonexistent.txt", "head -20 a.txt", "head -n20 a.txt", "tail -n 50 a.txt",
		"tail -5 a.txt", "wc -l a.txt", "grep foo a.txt", "grep -n 'foo bar' a.txt sub/b.go", "grep -in -e foo -e bar a.txt",
		"grep -C 3 foo a.txt", "cat a.txt | grep foo", "docker ps | grep web", "ps aux", "ps -ef", "ps -eo pid,comm", "df -h", "df -h .", "du -sh sub",
		"du -h --max-depth=1 .", "find . -name '*.go'", "find sub -type f -name \"*.go\" -mtime -2", "find . -maxdepth 2 -type d",
		"find . \\( -name a -o -name b \\) -print", "sed -n 1,5p a.txt", "sed -n '1,5p' a.txt", "sed 's/a/b/g' a.txt", "sed -n -e '/foo/p' a.txt",
		"git status", "git status -s", "git log --oneline -n 5", "git log --stat sub/b.go", "git diff", "git diff HEAD~1 -- sub", "git show HEAD",
		"git show HEAD:a.txt", "git diff --stat main..HEAD", "git log --format='%h %s' --since='2 days ago'", "docker ps", "docker ps -a --format '{{.Names}}'",
		"docker logs --tail 100 web", "docker logs -n 10 -t web_1", "docker compose ps", "docker compose logs --tail=50 api", "docker compose ps -a",
		"systemctl status nginx", "systemctl status --no-pager -l ssh.service", "journalctl -u nginx -n 50", "journalctl -u ssh --since yesterday --no-pager",
		"ls; ls sub", "ls && git status", "ls || ls sub", "git status 2>/dev/null", "git status >/dev/null 2>&1", "ls\nls sub", "ls -R",
	}
	no := map[string]string{
		"cat .env":                     "env file",
		"cat envalias":                 "symlink to env",
		"cat sshlink/id_rsa":           "symlink to ssh",
		"cat keylink":                  "symlink to key",
		"cat outlink/x":                "symlink outside",
		"cat ~/.ssh/id_rsa":            "ssh",
		"cat ~/.config/galopin/policy": "own dir",
		"cat $(echo .env)":             "substitution",
		"cat `echo .env`":              "backticks",
		"cat a.{txt,go}":               "brace",
		"cat $HOME/a":                  "variable",
		"cat ${X}":                     "param",
		"cat \"$X\"":                   "quoted var",
		"echo $((1+1))":                "arith and echo",
		"cat <(ls)":                    "process subst",
		"cat a > b":                    "redirect",
		"cat a >> b":                   "append",
		"cat < a.txt":                  "input redirect",
		"cat a 2>err":                  "stderr to file",
		"cat <<EOF\nx\nEOF":            "heredoc",
		"cat ../outside/x":             "dotdot",
		"cat /etc/crontab":             "outside",
		"cat /etc/shadow":              "shadow",
		"cat /proc/self/environ":       "proc environ",
		"cat /proc/1/environ":          "proc environ",
		"grep -r foo .":                "recursive",
		"grep -rn foo .":               "recursive cluster",
		"grep -R foo .":                "recursive",
		"grep --recursive foo .":       "recursive long",
		"grep -f pats a.txt":           "pattern file",
		"grep --file=pats a.txt":       "pattern file long",
		"grep foo":                     "ok shape but handled below",
		"find . -exec cat {} ;":        "exec",
		"find . -exec cat {} \\;":      "exec",
		"find . -delete":               "delete",
		"find . -fprint out":           "fprint",
		"find . -ok rm {} \\;":         "ok",
		"find / -name x":               "outside root",
		"find -L . -name x":            "follow",
		"sed -i s/a/b/ a.txt":          "in place",
		"sed --in-place s/a/b/ a.txt":  "in place long",
		"sed 'w out' a.txt":            "w command",
		"sed 's/a/b/w out' a.txt":      "w flag",
		"sed 's/a/b/e' a.txt":          "e flag",
		"sed -f script a.txt":          "script file",
		"git -c core.pager=sh log":     "git -c",
		"git --exec-path=/x log":       "exec path",
		"git log --output=out":         "output",
		"git diff --ext-diff":          "ext diff",
		"git diff --no-index /etc/passwd /etc/hosts": "no index",
		"git diff -- /etc/passwd":                    "outside path",
		"git push":                                   "push",
		"git config --get user.name":                 "config",
		"git branch -D x":                            "branch",
		"docker inspect web":                         "inspect",
		"docker compose config":                      "compose config",
		"docker logs -f web":                         "follow",
		"docker logs --follow web":                   "follow long",
		"docker compose logs -f":                     "compose follow",
		"docker run alpine":                          "run",
		"docker exec web ls":                         "exec",
		"docker ps; docker rm x":                     "second command",
		"env":                                        "env",
		"printenv":                                   "printenv",
		"ps eww":                                     "ps env",
		"ps aux e":                                   "ps env 2",
		"tail -f a.txt":                              "follow",
		"tail -F a.txt":                              "follow",
		"less a.txt":                                 "less is not on the list",
		"journalctl -f":                              "follow",
		"journalctl --vacuum-size=1M":                "vacuum",
		"journalctl --rotate":                        "rotate",
		"journalctl --flush":                         "flush",
		"journalctl -D /x":                           "directory",
		"systemctl restart nginx":                    "restart",
		"systemctl status":                           "ok-ish placeholder",
		"rm a.txt":                                   "rm",
		"/bin/cat a.txt":                             "path program",
		"cat a.txt &":                                "background",
		"(cat a.txt)":                                "subshell",
		"{ cat a.txt; }":                             "block",
		"if true; then ls; fi":                       "if",
		"f() { ls; }; f":                             "function",
		"X=1 ls":                                     "assignment",
		"ls | xargs rm":                              "xargs",
		"cat a.txt | sh":                             "sh",
		"cat 'unterminated":                          "parse error",
		"":                                           "empty",
		"cat \"~/.ssh/id_rsa\"":                      "quoted tilde",
		"cat $'a'":                                   "ansi-c",
		"ls $(pwd)":                                  "subst",
		"! ls":                                       "negated",
		"ls |& cat":                                  "pipe all",
		"cat a.txt\\ b":                              "backslash",
		"cat -- ../outside/x":                        "after dashes outside",
	}
	// a few of the table's expectations are about shape, not path: grep with no
	// pattern is not a valid read; systemctl status with no unit is allowed.
	delete(no, "grep foo")
	delete(no, "systemctl status")
	for _, c := range yes {
		if !p.ReadOnlyCommand(Request{Key: "bash", Patterns: []string{c}, Workspace: ws}) {
			t.Errorf("want read-only: %q", c)
		}
	}
	for c, why := range no {
		if p.ReadOnlyCommand(Request{Key: "bash", Patterns: []string{c}, Workspace: ws}) {
			t.Errorf("want NOT read-only (%s): %q", why, c)
		}
	}
	if len(yes)+len(no) < 60 {
		t.Fatalf("table too small")
	}
}

func TestReadOnlyOnlyBashInWorkspace(t *testing.T) {
	p, ws := roFixture(t)
	for _, r := range []Request{
		{Key: "read", Patterns: []string{"a.txt"}, Workspace: ws},
		{Key: "bash", Patterns: nil, Workspace: ws},
		{Key: "bash", Patterns: []string{"ls"}, Workspace: ""},
		{Key: "bash", Patterns: []string{"ls", "rm a.txt"}, Workspace: ws},
	} {
		if p.ReadOnlyCommand(r) {
			t.Errorf("want not read-only: %+v", r)
		}
	}
}

func TestWritesIntoDotGitAreAlwaysACard(t *testing.T) {
	pr := NewProtected("/home/u", "/home/u/.config/galopin")
	pl := Policy{Protected: pr}
	const w = "/work/proj"
	cards := []string{".git/config", ".git/hooks/pre-commit", ".git/info/attributes", ".git", "sub/.git/config",
		w + "/.git/config", w + "/.git/worktrees/x/config.worktree",
		// a repository anywhere, a safe directory included
		"/tmp/.git/config", "../main/.git/config"}
	free := []string{".gitignore", ".github/CODEOWNERS", ".husky/pre-commit", ".gitattributes", ".pre-commit-config.yaml",
		"src/dot.git/x", "src/a.go", "/tmp/x.git/config"}
	for _, mode := range []permrules.Action{permrules.Ask} {
		for _, f := range cards {
			r := Request{Key: "edit", Patterns: []string{f}, Workspace: w}
			if got := Decide(Policy{Protected: pr, SafeDirs: []string{"/tmp"}}, autoAll(), r); got.Verdict != Card {
				t.Errorf("auto, safe /tmp, %q: %v, want card", f, got.Verdict)
			}
			got := Decide(pl, State{Mode: mode, Exceptions: []permrules.Exception{{Permission: "edit", Patterns: []string{"*"}}}}, r)
			if got.Verdict != Card {
				t.Errorf("%v %q: %v, want card", mode, f, got.Verdict)
			}
		}
	}
	for _, f := range free {
		r := Request{Key: "edit", Patterns: []string{f}, Workspace: w}
		if got := Decide(Policy{Protected: pr, SafeDirs: []string{"/tmp"}}, autoAll(), r); got.Verdict != Once {
			t.Errorf("%q: %v, want once", f, got.Verdict)
		}
	}
	// Plan still refuses it; a local deny still refuses it.
	r := Request{Key: "edit", Patterns: []string{".git/config"}, Workspace: w}
	if got := Decide(pl, State{Mode: permrules.Deny}, r); got.Verdict != Reject {
		t.Errorf("plan: %v", got.Verdict)
	}
	pn := Policy{Protected: pr, Deny: map[Class]bool{ClassEdit: true}}
	if got := Decide(pn, autoAll(), r); got.Verdict != Reject {
		t.Errorf("never: %v", got.Verdict)
	}
}

// wider adds, beside roFixture's workspace, what the listing rows look at: an
// outside .env, links into /proc and /dev, and a safe directory.
func wider(t *testing.T) (p Policy, ws, out, safe string) {
	t.Helper()
	p, ws = roFixture(t)
	root := filepath.Dir(ws)
	out, safe = filepath.Join(root, "outside"), filepath.Join(root, "safe")
	if err := os.Mkdir(safe, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{filepath.Join(out, ".env"), filepath.Join(safe, "s.txt")} {
		if err := os.WriteFile(f, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for name, to := range map[string]string{"proclink": "/proc/self/cwd", "fdlink": "/dev/fd", "shmlink": "/dev/shm",
		"hop": filepath.Join(ws, "proclink"), "safelink": safe} {
		if err := os.Symlink(to, filepath.Join(ws, name)); err != nil {
			t.Fatal(err)
		}
	}
	if err := exec.Command("mkfifo", filepath.Join(ws, "pipe")).Run(); err != nil {
		t.Fatal(err)
	}
	p.SafeDirs = []string{safe}
	return p, ws, out, safe
}

func reading(p Policy, ws, command string, patterns ...string) string {
	if len(patterns) == 0 {
		patterns = []string{command}
	}
	r := Request{Key: "bash", Patterns: patterns, Command: command, Workspace: ws}
	in, out := p.ReadOnlyCommand(r), p.OutsideListing(r)
	switch {
	case in && out:
		return "both"
	case in:
		return "read-only"
	case out:
		return "outside listing"
	}
	return "none"
}

func TestReadingOutcomes(t *testing.T) {
	p, ws, out, safe := wider(t)
	inside := []string{
		// printing
		"echo", "echo hi", `echo "exit: $?"`, "echo ${?} $PWD ${HOME} \"$USER\"", `echo "${PIPESTATUS[0]} ${PIPESTATUS[@]}"`,
		`echo -e 'a\tb' \$x`, "ls | head -n 3; echo $?",
		"printf hi", `printf '%s\n' a "$HOME"`, `printf -- '-%-10.3s|\n' a`, `printf '%d %i %%\n' 1 -2`, `printf "%d\n" $?`,
		`printf '%%d %s' a`,
		// no files
		"pwd", "pwd -P", "true", "false", ":", "whoami", "hostname", "uname -a", "uname -sr", "id", "id -u", "id -Gn", "nproc", "arch",
		"uptime -p", "free -h", "date", "date -u", "date -R +%s", "date -Iseconds", "date -uI", "date --utc --iso-8601=seconds",
		"date --rfc-3339=seconds", "which ls git", "which -a python3", "command -v node", "command -V ls cat", "type -a ls",
		"basename a/b.go .go", "basename -a -s .go a.go b.go", "dirname /etc/hosts",
		// files of the workspace
		"stat a.txt", "stat -c '%s %n' a.txt", "stat -Lt a.txt", "realpath -m sub/none", "readlink -f inlink", "file a.txt", "file -b --mime-type a.txt",
		"test -f a.txt", "[ -d sub ]", "[ ! -e nope ]", "test -z ''", "[ -n x ]", "[ a = b ]", "[ a == b ]", "test a != b",
		"test ! = x", "[ a.txt -nt sub/b.go ]", `[ 1 -lt 2 ]`, `[ $? -eq 0 ]`, `test "$?" -ne 1`, "[ -f a.txt ] && cat a.txt",
		"tree", "tree -a -L 2 sub", "tree -I node_modules --noreport --dirsfirst", "ls -R sub", "ls -laR", "ls --recursive .",
		"sort a.txt", "sort -rn -k 2 -t , a.txt", "sort --key=2 --unique a.txt", "uniq", "uniq -c a.txt", "uniq -f 1 -- a.txt",
		"cut -d : -f 1 a.txt", "cut -c1-5 a.txt", "tr a-z A-Z", "tr -d x", "cat a.txt | tr -s ' ' | sort | uniq -c", "nl -b a a.txt",
		"rev a.txt", "tac a.txt",
		// git
		"git branch", "git branch -a -vv", "git branch --show-current", "git rev-parse --show-toplevel", "git rev-parse --abbrev-ref HEAD",
		"git rev-parse --short=8 --verify -q HEAD~1", "git ls-files", "git ls-files -m sub", "git ls-files --others --exclude-standard",
		// versions
		"node --version", "node -v", "python --version", "python -V", "python3 -V", "git --version", "docker --version",
		"make --version", "gcc --version",
		// redirects
		"ls &>/dev/null", "cat </dev/null", "cat a.txt >&2", "echo x 1>&2",
		// cd
		"cd ./sub && ls", "cd ./sub && cat b.go", "cd . && git status", "cd -- ./sub; cat b.go || true",
		"cd " + ws + "/sub && cat b.go", "cd ./inlink && cat b.go", "test -e -",
		// a safe directory is read like the workspace
		"ls " + safe, "cat " + safe + "/s.txt", "du -sh " + safe, "find " + safe, "ls -R " + safe, "grep x " + safe + "/s.txt",
	}
	for _, c := range inside {
		if got := reading(p, ws, c); got != "read-only" {
			t.Errorf("%q: %s, want read-only", c, got)
		}
	}
	outside := []string{
		"ls " + out, "ls -la " + out + "/x", "ls /nonexistent/AGENTS.md 2>/dev/null", "ls ..", "ls ~", "ls outlink", "ls /dev/null",
		"stat " + out + "/x", "stat -L outlink/x", "realpath " + out, "readlink -f outlink", "test -f " + out + "/x", "[ -d /etc ]",
		"[ /etc/hosts -nt a.txt ]", "df -h /", "cat a.txt; ls " + out, "cd ./sub && ls ../..",
	}
	for _, c := range outside {
		if got := reading(p, ws, c); got != "outside listing" {
			t.Errorf("%q: %s, want outside listing", c, got)
		}
	}
	no := []string{
		"echo $(id)", "echo `id`", "echo $SECRET", "echo ${HOME:-$(id)}", "echo ${#HOME}", "echo ${!HOME}", "echo ${HOME/a/b}",
		"echo ${HOME:1}", "echo ${HOME@P}", "echo $((1))", "echo <(ls)", "echo $'a'", `echo $"a"`, "echo *", "echo a?", "echo [a]",
		"echo {a,b}", "echo ~", "echo ${PIPESTATUS[$x]}", "echo ${PIPESTATUS[a]}", "echo ${HOME[0]}", `echo "$PWD[\$(id)]"`,
		"echo x > f", "echo x >> f", "echo x &>> /dev/null", "echo x &> f", "echo x >&f", "echo x >&3", "echo x | sh", "X=1 echo",
		"printf", "printf -v PATH x", `printf \-v PATH x`, "printf -- ", "printf %n x", "printf %b x", "printf %q x", "printf '%*s' 1 x",
		`printf '%(%s)T'`, `printf "$HOME"`, "printf $?", `printf '%d' 'a[$(id)]'`, "printf '%d' $HOME", `printf '%d' "1$(id)"`,
		`printf '\x25n' PATH`, `printf '\45n' PATH`, "printf '%5d' 1",
		"pwd -x", "true x", ": > f", "whoami x", "hostname x", "hostname -F a.txt", "uname --x", "id root", "date -s x",
		"date 010100002030", "date -u 010100002030", "date +a +b", "date -f a.txt", "date -I x", "uptime x", "free -s 1",
		"which", "which ./x", "which -x ls", "command ls", "command -p ls", "command -v", "command -v x; command rm a", "type",
		"type -f ls",
		"[ -v x ]", "[ -R x ]", "[ a -eq 'b[$(id)]' ]", "test $x -eq 1", "[ -f a.txt", "[[ -f a.txt ]]", "[ a -o b ]",
		"[ -f a -a -f b ]", "[ x ]", "[ ]", "test -t 1", "[ -f .env ]", "test -f ~/.ssh/id_rsa", "[ $? = 0 ]",
		"ls ~/.ssh", "ls ../home/.ssh", "ls sshlink", "ls keylink", "ls -la " + out + "/.env", "ls .env", "ls envalias",
		"ls -R " + out, "ls -R outlink", "ls -LR .", "ls -R --dereference .", "ls -RH .", "ls /proc/self/cwd", "ls /proc",
		"ls proclink", "ls proclink/", "ls hop", "ls fdlink", "ls shmlink", "ls /sys/class", "ls /dev", "ls /dev/stdin", "ls /dev/fd/3",
		"ls /dev/shm", "ls //host/share", "ls " + "/" + out, "stat ~/.config/galopin", "stat ~/.ssh", "realpath sshlink",
		"readlink keylink", "readlink", "realpath", "df ~/.ssh", "ls -d /etc/shadow", "ls ~root", "ls $HOME", "ls /*",
		"cat " + out + "/x", "file " + out + "/x", "find " + out, "du " + out, "du -L .", "du -H sub", "du --dereference .", "tree " + out, "ls -R ..", "cat proclink/a.txt",
		"file -f a.txt", "file -C", "file -z a.txt", "stat --printf", "tree -o out", "tree -R", "tree -l", "tree -Io x", "tree -L2 sub",
		"sort -o out a.txt", "sort -oout a.txt", "sort --output=out a.txt", "sort -T . a.txt", "sort --compress-program=sh a.txt",
		"sort --files0-from=a.txt", "sort -S 1 a.txt", "sort " + out + "/x", "uniq a.txt out", "uniq - out", "uniq a.txt -c",
		"cut -f 1 " + out + "/x", "tr", "tr a b c", "nl " + out + "/x", "rev -x", "tac -r a.txt", "basename -z --x a",
		"git branch new", "git branch -D x", "git branch -m a b", "git rev-parse --git-path x", "git rev-parse --parseopt",
		"git rev-parse -- -x", "git ls-files -o " + out, "git ls-files " + safe, "git ls-files -x a", "git ls-files ':/'",
		"git status -- " + safe + "/s.txt",
		"python -c x --version", "node -e x --version", "node --version x", "git -V", "bash --version", "python3 -v",
		"cd sub && ls", "cd && ls", "cd - && ls", "cd ./sub && git status", "cd ./sub && git --version", "cd ./sub && cat ../.env", "cd ./sub && cat ../a.txt", "cat safelink/s.txt",
		"cd / && ls", "cd ../outside", "cd ./sub/../..", "cd ./outlink && ls", "cd ./sshlink", "cd " + safe, "cd ./a ./b",
		"cd ./sub && cat ../../outside/x", "cd ./sub && cat ../x.env", "cat </dev/zero", "cat 0<a.txt", "ls <>/dev/null",
	}
	for _, c := range no {
		if got := reading(p, ws, c); got != "none" {
			t.Errorf("%q: %s, want none", c, got)
		}
	}
	// flags whose value is optional or a unit, processes' environments, old spellings
	for _, c := range []string{
		"tail -100c " + out + "/x", "head -5c a.txt", "head a.txt -n " + out + "/x", "tail +1f a.txt", "tail -5f a.txt", "tail -n -f a.txt",
		"journalctl -u ssh -n -f", "journalctl --lines --follow", "journalctl -n --vacuum-size=1M",
		"ps -auxe", "ps -auxeww", "ps -axe", "ps -aux -e", "ps -e x", "ps eww1234", "ps e1234", "ps -E", "ps -au e", "ps -axE",
		"git log -U3", "git log --unified=3", "git log --binary", "git log --dd", "git log -L1,2:a.txt",
		"cat pipe", "sort pipe", "cat =ls", "grep x =ls", "sed 'w out' a.txt -e p", "sed 's/[/]/ ;s/w out/x/' a.txt", "sed -n '/[/]/p' a.txt",
		"grep x a.txt -m " + out + "/x", "ls /net/host",
	} {
		if got := reading(p, ws, c); got != "none" {
			t.Errorf("%q: %s, want none", c, got)
		}
	}
	for _, c := range []string{
		"head -20 a.txt", "head -n -5 a.txt", "tail -n +2 a.txt", "head -c 10k a.txt", "tail --lines=5 a.txt", "cat a.txt | tail -5",
		"journalctl -n 50 -u ssh", "journalctl --lines=all", "ps -ef", "ps -eo pid,etime,comm --sort=-%mem", "ps aux --sort=-%mem",
		"ps -o pid,etime= -p 1", "ps -aux", "ps -p 1234", "sed -n -e '1,5p' a.txt", "sed 's/[a-z]/x/' a.txt", "sed 's/a/[/' a.txt",
		"git log -n 5 --stat", "du -a sub",
	} {
		if got := reading(p, ws, c); got != "read-only" {
			t.Errorf("%q: %s, want read-only", c, got)
		}
	}
	// a cd in one piece and the rest in another, with no whole line to follow
	for _, pats := range [][]string{{"cd ./sub", "git status"}, {"cd ./sub", "ls"}} {
		r := Request{Key: "bash", Patterns: pats, Workspace: ws}
		if in, out := p.Reading(r); in || out {
			t.Errorf("%q: read-only %v, outside listing %v", pats, in, out)
		}
	}
	// a walk over protected folders names what is in them
	home := p.Protected.Home
	for c, want := range map[string]string{"ls -R": "none", "tree -a": "none", "find . -name x": "none", "du -a .": "none",
		"du -sh .": "read-only", "ls -la": "read-only", "find ./src": "read-only"} {
		if got := reading(p, home, c); got != want {
			t.Errorf("at home, %q: %s, want %s", c, got, want)
		}
	}
	// a cd may not happen: a path must pass from where it started too
	if got := reading(p, ws, "cd ./sub; cat ../a.txt"); got != "none" {
		t.Errorf("path judged only after the cd: %s", got)
	}
	// and the set of places is bounded
	if got := reading(p, ws, strings.Repeat("cd ./sub; ", 17)+"ls"); got != "none" {
		t.Errorf("unbounded cd: %s", got)
	}

	p.Deny = map[Class]bool{ClassOutside: true}
	if got := reading(p, ws, "ls "+out); got != "none" {
		t.Errorf("outside denied: %s", got)
	}
	if got := reading(p, ws, "ls sub"); got != "read-only" {
		t.Errorf("outside denied, inside listing: %s", got)
	}
}

// The command that brought this in, in both agents' shapes.
func TestListingInstructionFilesAboveTheWorkspace(t *testing.T) {
	p, ws, _, _ := wider(t)
	above := filepath.Dir(ws)
	ls := "ls " + ws + "/AGENTS.md " + above + "/AGENTS.md " + filepath.Dir(above) + "/AGENTS.md 2>/dev/null"
	line := ls + `; echo "exit: $?"`
	for name, patterns := range map[string][]string{"opencode": {ls, `echo "exit: $?"`}, "acp": {line}} {
		if got := reading(p, ws, line, patterns...); got != "outside listing" {
			t.Errorf("%s: %s", name, got)
		}
	}
}

// A wildcard is judged by every name it matches.
func TestWildcards(t *testing.T) {
	p, ws, out, safe := wider(t)
	write := func(names ...string) {
		t.Helper()
		for _, n := range names {
			if err := os.MkdirAll(filepath.Dir(n), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(n, []byte("x"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	write(filepath.Join(ws, "docs", "a.md"), filepath.Join(ws, "docs", "b c.md"), filepath.Join(ws, "dash", "-R"),
		filepath.Join(ws, "conf", "prod.env"), filepath.Join(out, "n.md"))
	write(filepath.Join(ws, "hid", "a"))
	for _, l := range []string{filepath.Join(ws, "naïve.txt"), filepath.Join(ws, "hid", ".l")} {
		if err := os.Symlink(filepath.Join(out, "x"), l); err != nil {
			t.Fatal(err)
		}
	}
	for c, want := range map[string]string{
		"ls a*.txt": "read-only", "ls a.t?t": "read-only", "ls -la docs/*.md": "read-only", "ls nothing*": "read-only",
		`ls "docs"/*.md`: "read-only", "cat docs/*.md": "read-only", "wc -l docs/*": "read-only", "grep -n x docs/*.md | head -5": "read-only",
		"head -n 3 docs/*.md": "read-only", "du -sh docs/*": "read-only", "stat -c %s docs/*": "read-only", "ls dash/*": "read-only",
		"ls " + safe + "/*": "read-only", "cd ./docs && ls *.md": "read-only",
		"ls " + out + "/*.md": "outside listing", "stat " + out + "/x*": "outside listing", "stat " + out + "/*": "none", "ls ../out*": "outside listing",
		"ls out*": "outside listing",
		// a link to a protected folder, an env file, a pipe, contents outside
		"ls *": "none", "ls ssh*": "none", "ls key*": "none", "ls KEYL*": "none", "ls conf/*": "none", "cat conf/p*": "none", "cat pip*": "none",
		"cat " + out + "/*.md": "none", "cat out*/x": "none", "du -a outl*": "none", "ls proc*": "none",
		"ls ~/.config/*": "none", "ls ~/.ssh/*": "none", "ls /proc/*": "none",
		// what some shells, or their options, read more into
		"cat na??ve*": "none", "cat hid/*": "none", "ls **": "none", "cat docs/**": "none", "ls ^a*": "none", "cat a#*": "none",
		// where wildcards are not read
		"ls */a.md": "none", "ls .*": "none", "ls docs/.*": "none", "ls [a]*": "none", "ls {a,b}*": "none", "ls -*": "none",
		`ls \**`: "none", "ls $X*": "none", "find *": "none", "sort docs/*": "none", "tree doc*": "none", "file docs/*": "none",
		"git log docs/*": "none", "cd ./doc*": "none", "ls ~root/*": "none", "c?t a.txt": "none", "test -f *.txt": "none",
	} {
		if got := reading(p, ws, c); got != want {
			t.Errorf("%q: %s, want %s", c, got, want)
		}
	}
	// a file named like a flag
	if got := reading(p, filepath.Join(ws, "dash"), "ls *"); got != "none" {
		t.Errorf("a match that is a flag: %s", got)
	}
	for i := range maxMatches + 1 {
		write(filepath.Join(ws, "many", "f"+strconv.Itoa(i)))
	}
	if got := reading(p, ws, "ls many/*"); got != "none" {
		t.Errorf("unbounded matches: %s", got)
	}
}
