package mcpconn

import (
	"bytes"
	"encoding/json"
	"errors"
	"galopin/internal/procreap"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"galopin/internal/terminal"
)

// stdioConn is one server process, one channel (PROTOCOL.md §10.6).
type stdioConn struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	sinkMu  sync.Mutex
	sink    *sink // who hears the process; rebound when a kept process meets a new channel
	closing atomic.Bool
	gen     atomic.Int64 // how many channels have used this process (ids are remapped per generation)
	done    chan struct{}

	mu      sync.Mutex
	lastErr string

	reason, detail string // how it ended; valid once done is closed
	status         string // the exit status alone, no stderr; valid once done is closed
}

// startStdio starts the entry's process. Newline-delimited JSON-RPC goes over
// its stdin and stdout; its stderr goes to galopin's log, never over the link.
func startStdio(e *Entry, s *sink) (*stdioConn, error) {
	// The environment minus galopin's and opencode's own secrets, plus the
	// entry's env (which is where a server's own secrets live).
	env := terminal.ScrubEnv(os.Environ())
	for k, v := range e.Env {
		env = append(env, k+"="+v)
	}
	// A desktop app started from the Dock or Finder has a minimal PATH, not the shell's: the
	// command (and `#!/usr/bin/env node` behind it) must still be found.
	env, command := withToolPath(env, e.Command)
	cmd := exec.Command(command, e.Args...)
	cmd.Env = env
	cmd.Dir = e.Cwd
	setProcAttrs(cmd)
	c := &stdioConn{cmd: cmd, sink: s, done: make(chan struct{})}
	out := &lineSplitter{limit: maxReadBytes, fn: func(line []byte) { c.curSink().message(append([]byte(nil), line...)) }}
	errw := &lineSplitter{limit: 4096, fn: func(line []byte) {
		text := strings.TrimSpace(string(line))
		c.mu.Lock()
		c.lastErr = text
		c.mu.Unlock()
		c.curSink().logf("connector %s: %s", e.Name, text)
	}}
	cmd.Stdout = out
	cmd.Stderr = errw
	// A grandchild that keeps the pipes open must not keep Wait from returning.
	cmd.WaitDelay = time.Second
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	c.stdin = stdin
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	procreap.Track(cmd)
	go func() {
		err := cmd.Wait()
		out.flush()
		errw.flush()
		if out.dropped > 0 {
			c.curSink().logf("connector %s: dropped %d message(s) over %d bytes", e.Name, out.dropped, maxReadBytes)
		}
		// Recorded before Done closes, so an open that sees the process gone
		// can say why.
		c.reason, c.detail = c.exitReason(err)
		c.status = "exit status 0"
		if err != nil {
			c.status = err.Error()
		}
		close(c.done)
		if c.closing.Load() {
			return
		}
		c.curSink().closed(c.reason, c.detail)
	}()
	return c, nil
}

func (c *stdioConn) curSink() *sink {
	c.sinkMu.Lock()
	defer c.sinkMu.Unlock()
	return c.sink
}

// rebind points the process's output at another channel (or at the hub, while
// it is kept without one).
func (c *stdioConn) rebind(s *sink) {
	c.sinkMu.Lock()
	c.sink = s
	c.sinkMu.Unlock()
}

// LastStderr is the last line the process wrote to stderr.
func (c *stdioConn) LastStderr() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.lastErr
}

func (c *stdioConn) exitReason(err error) (reason, detail string) {
	status := "exit status 0"
	reason = "exited"
	if err != nil {
		status = err.Error()
		var ee *exec.ExitError
		if !errors.As(err, &ee) || ee.ExitCode() != 0 {
			reason = "crashed"
		}
	}
	if last := c.LastStderr(); last != "" {
		status += ": " + last
	}
	return reason, status
}

func (c *stdioConn) Send(msg []byte) {
	// One message per line: whitespace between tokens may hold newlines.
	line, err := compactJSON(msg)
	if err != nil {
		c.curSink().logf("connector: dropping a message that is not JSON")
		return
	}
	if _, err := c.stdin.Write(append(line, '\n')); err != nil && !c.closing.Load() {
		c.curSink().logf("connector: writing to the server failed: %v", err)
	}
}

// Pid is the server process's id.
func (c *stdioConn) Pid() int { return c.cmd.Process.Pid }

// ExitStatus is how the process ended, without anything it wrote; valid once Done is closed.
func (c *stdioConn) ExitStatus() string { return c.status }

// Exit is how the process ended; valid once Done is closed.
func (c *stdioConn) Exit() (reason, detail string) { return c.reason, c.detail }

func (c *stdioConn) Done() <-chan struct{} { return c.done }

// Close closes stdin, then asks the process group to stop (SIGTERM), then
// kills it after two seconds.
func (c *stdioConn) Close() {
	if !c.closing.CompareAndSwap(false, true) {
		return
	}
	_ = c.stdin.Close()
	go func() {
		select {
		case <-c.done:
			return
		case <-time.After(300 * time.Millisecond):
		}
		signalGroup(c.cmd, syscall.SIGTERM)
		select {
		case <-c.done:
		case <-time.After(2 * time.Second):
		}
		// The group may outlive its leader: always send the last signal.
		signalGroup(c.cmd, syscall.SIGKILL)
	}()
}

func compactJSON(b []byte) ([]byte, error) {
	var buf bytes.Buffer
	if err := json.Compact(&buf, b); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// withToolPath adds to PATH the places a server's tools usually live when the process was not
// started from a shell: the directory of the command itself (a node bin script sits beside its
// node under nvm, volta and the like), Homebrew's and the user's own bin directories. They go
// after the PATH it has, so nothing that resolved before resolves differently. A bare command
// is looked up on that whole PATH, not on galopin's own.
func withToolPath(env []string, command string) ([]string, string) {
	current := ""
	idx := -1
	for i, kv := range env {
		if strings.HasPrefix(kv, "PATH=") {
			current, idx = kv[len("PATH="):], i
		}
	}
	var extra []string
	if filepath.IsAbs(command) {
		extra = append(extra, filepath.Dir(command))
	}
	if home, err := os.UserHomeDir(); err == nil {
		extra = append(extra, filepath.Join(home, ".volta", "bin"), filepath.Join(home, ".local", "bin"))
	}
	// The desktop app's own Node, when it passes one (GALOPIN_NODE_DIR).
	for _, kv := range env {
		if strings.HasPrefix(kv, "GALOPIN_NODE_DIR=") {
			extra = append(extra, kv[len("GALOPIN_NODE_DIR="):])
		}
	}
	extra = append(extra, "/opt/homebrew/bin", "/usr/local/bin")
	seen := map[string]bool{}
	var dirs []string
	for _, d := range filepath.SplitList(current) {
		if d != "" && !seen[d] {
			seen[d] = true
			dirs = append(dirs, d)
		}
	}
	for _, d := range extra {
		if st, err := os.Stat(d); err == nil && st.IsDir() && !seen[d] {
			seen[d] = true
			dirs = append(dirs, d)
		}
	}
	joined := "PATH=" + strings.Join(dirs, string(filepath.ListSeparator))
	if idx >= 0 {
		env[idx] = joined
	} else {
		env = append(env, joined)
	}
	if !strings.ContainsRune(command, filepath.Separator) {
		for _, d := range dirs {
			p := filepath.Join(d, command)
			if st, err := os.Stat(p); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
				return env, p
			}
		}
	}
	return env, command
}
