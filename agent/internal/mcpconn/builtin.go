package mcpconn

import (
	"context"
	"io"
	"sync"
	"sync/atomic"
	"time"
)

// A built-in connector is an MCP server galopin runs itself, in this process
// (PROTOCOL.md §10.8): no subprocess, no mcp.json entry. It speaks MCP as
// newline-delimited JSON over a pair of pipes, so it goes through the same
// channel as a stdio server (the size cap, the audit line, the idle close and
// the config-change close all apply).

// Builtin describes one built-in connector.
type Builtin struct {
	Name        string
	Description string
	// Present says whether the connector has anything to offer now; when it
	// does not, mcp.list does not show it (and an open is refused as unknown).
	Present func() bool
	// Signature changes whenever Present or what the connector serves may have
	// changed; the hub re-reads its list when it does (its change poll).
	Signature func() string
	// Serve runs one MCP session on in/out until it ends or ctx does.
	Serve func(ctx context.Context, in io.ReadCloser, out io.WriteCloser) error
	// MaxMessage raises the message cap for what this connector sends and is
	// sent (0: the link's MaxMessageBytes).
	MaxMessage int
}

// builtinConn is one channel's session with a built-in server.
type builtinConn struct {
	sinkv   *sink
	inW     *io.PipeWriter
	cancel  context.CancelFunc
	closing atomic.Bool
	done    chan struct{}

	mu      sync.Mutex
	sendMu  sync.Mutex
	reason  string
	detail  string
	exitErr error
}

func startBuiltin(b *Builtin, s *sink) *builtinConn {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	c := &builtinConn{sinkv: s, inW: inW, cancel: cancel, done: make(chan struct{})}
	limit := maxReadBytes
	if b.MaxMessage+(1<<20) > limit {
		limit = b.MaxMessage + (1 << 20)
	}
	split := &lineSplitter{limit: limit, fn: func(line []byte) { s.message(append([]byte(nil), line...)) }}
	served := make(chan error, 1)
	go func() {
		err := b.Serve(ctx, inR, outW)
		_ = outW.Close()
		_ = inR.Close()
		served <- err
	}()
	go func() {
		_, _ = io.Copy(split, outR)
		split.flush()
		err := <-served
		c.mu.Lock()
		c.exitErr = err
		c.mu.Unlock()
		if split.dropped > 0 {
			s.logf("connector %s: dropped %d message(s) over %d bytes", b.Name, split.dropped, limit)
		}
		close(c.done)
		if c.closing.Load() {
			return
		}
		detail := "the built-in server ended"
		if err != nil {
			detail += ": " + err.Error()
		}
		s.closed("exited", detail)
	}()
	return c
}

func (c *builtinConn) Send(msg []byte) {
	line, err := compactJSON(msg)
	if err != nil {
		c.sinkv.logf("connector: dropping a message that is not JSON")
		return
	}
	c.sendMu.Lock()
	defer c.sendMu.Unlock()
	if _, err := c.inW.Write(append(line, '\n')); err != nil && !c.closing.Load() {
		c.sinkv.logf("connector: writing to the built-in server failed: %v", err)
	}
}

// Close ends the session: the server sees its input close and its context end.
func (c *builtinConn) Close() {
	if !c.closing.CompareAndSwap(false, true) {
		return
	}
	_ = c.inW.Close()
	go func() {
		select {
		case <-c.done:
		case <-time.After(300 * time.Millisecond):
		}
		c.cancel()
	}()
}

func (c *builtinConn) Done() <-chan struct{} { return c.done }
