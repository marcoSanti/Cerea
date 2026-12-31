package main

// The agents of this computer and their state (ADR 0180): which are found, which
// run, which one is the default. agentHost starts them; what a running one is
// wired to is the machine's (attach).

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"galopin/internal/backend"
)

const (
	agentsFileName = "agents.json"
	// How often an agent not there yet is looked for, and how often a failed one is
	// started again at most.
	agentsLookEvery  = time.Minute
	agentsRetryEvery = 10 * time.Minute

	agentReady    = "ready"
	agentStarting = "starting"
	agentFailed   = "failed"
)

// agentsFile is <state dir>/agents.json: the user's default, and the agents that
// have run here, whose sessions a listing without them would lose.
type agentsFile struct {
	Default string   `json:"default,omitempty"`
	Ran     []string `json:"ran,omitempty"`
}

type agentStatus struct {
	state, detail, version string
	skill                  bool
	back                   runningBackend
	tried                  time.Time
}

type agentHost struct {
	path   string // agents.json
	paired string // the engine of the pairing, "" for a custom ACP agent
	// discovering: other agents than the paired one are looked for and started.
	discovering bool
	find        func(engine string) (agentFound, bool)
	// start runs one agent. detail is a sentence for the user (a newer version),
	// and with an error it says why it did not start.
	start func(ctx context.Context, f agentFound) (back runningBackend, version, detail string, err error)
	// skill puts the delegation skill in place for a running agent and says
	// whether it is there; nil in tests that do not care.
	skill func(engine string, b runningBackend) bool
	// attach wires an agent that became ready after the machine was built.
	attach func(ctx context.Context, b backend.Backend)
	logf   func(string, ...any)
	now    func() time.Time

	mu       sync.Mutex
	file     agentsFile
	status   map[string]*agentStatus
	stopped  bool
	starting sync.WaitGroup
}

func newAgentHost(stateDir, paired string) *agentHost {
	h := &agentHost{
		path: filepath.Join(stateDir, agentsFileName), paired: paired, find: findAgent,
		status: map[string]*agentStatus{}, logf: logf, now: time.Now,
	}
	body, err := os.ReadFile(h.path)
	if err == nil {
		err = json.Unmarshal(body, &h.file)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		logf("warning: %s is not readable, using the pairing's agent as the default: %v", h.path, err)
	}
	return h
}

func (h *agentHost) saveLocked() error {
	body, err := json.Marshal(h.file)
	if err != nil {
		return err
	}
	return writeFileAtomic(h.path, append(body, '\n'), 0o600)
}

// preferred is the agent the user or the pairing chose as default.
func (h *agentHost) preferred() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.file.Default != "" {
		return h.file.Default
	}
	return h.paired
}

// rank orders the running backends: the chosen default first, then agentOrder.
func (h *agentHost) rank(b backend.Backend) int {
	engine := h.engineOf(b)
	switch i := slices.Index(agentOrder, engine); {
	case engine != "" && engine == h.preferred():
		return 0
	case i >= 0:
		return 1 + i
	}
	return 1 + len(agentOrder)
}

// engineOf is the engine a backend runs, "" for none galopin knows.
func (h *agentHost) engineOf(b backend.Backend) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	for engine, s := range h.status {
		if s.back != nil && backend.Backend(s.back) == b {
			return engine
		}
	}
	return ""
}

// adopt records an agent started outside the host: the one of a run that looks
// for no other.
func (h *agentHost) adopt(engine string, b runningBackend) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.status[engine] = &agentStatus{state: agentReady, version: b.Version(), back: b, skill: h.hasSkill(engine, b)}
}

func (h *agentHost) hasSkill(engine string, b runningBackend) bool {
	return h.skill != nil && h.skill(engine, b)
}

// candidates is the engines to run now: those found, plus the pairing's (which is
// listed as failed when it is not).
func (h *agentHost) candidates() []agentFound {
	var out []agentFound
	for _, engine := range agentOrder {
		f, ok := h.find(engine)
		if !ok {
			if engine != h.paired {
				continue
			}
			f = agentFound{engine: engine}
		}
		out = append(out, f)
	}
	return out
}

// claim marks an agent as starting; false when it is running or starting already,
// or failed too recently to be tried again.
func (h *agentHost) claim(engine string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.status[engine]
	if h.stopped || s != nil && (s.state != agentFailed || h.now().Sub(s.tried) < agentsRetryEvery) {
		return false
	}
	h.status[engine] = &agentStatus{state: agentStarting, tried: h.now()}
	h.starting.Add(1)
	return true
}

// run starts a claimed agent and records what became of it.
func (h *agentHost) run(ctx context.Context, f agentFound) runningBackend {
	defer h.starting.Done()
	var (
		back            runningBackend
		version, detail string
		err             error
	)
	if len(f.cmd) == 0 {
		detail = agentName(f.engine) + " is not installed on this computer."
		err = errors.New("not installed")
	} else {
		back, version, detail, err = h.start(ctx, f)
	}
	skill := err == nil && h.hasSkill(f.engine, back)
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.status[f.engine]
	s.tried = h.now()
	s.version = version
	if err != nil {
		if detail == "" {
			detail = agentName(f.engine) + " did not start. The galopin log on that computer says why."
		}
		s.state, s.detail = agentFailed, detail
		h.logf("warning: %s is not offered: %v", agentName(f.engine), err)
		return nil
	}
	s.state, s.detail, s.back, s.skill = agentReady, detail, back, skill
	h.logf("%s started (backend %s %s)", agentName(f.engine), back.ID(), back.Version())
	if !slices.Contains(h.file.Ran, f.engine) {
		h.file.Ran = append(h.file.Ran, f.engine)
		if err := h.saveLocked(); err != nil {
			h.logf("warning: could not record the agents of this computer: %v", err)
		}
	}
	return back
}

// boot starts the first agent that will run, the chosen default before the
// others, and leaves the rest to startRest. nil when none starts.
func (h *agentHost) boot(ctx context.Context) runningBackend {
	found := h.candidates()
	preferred := h.preferred()
	slices.SortStableFunc(found, func(a, b agentFound) int {
		switch preferred {
		case a.engine:
			return -1
		case b.engine:
			return 1
		}
		return 0
	})
	for _, f := range found {
		if !h.claim(f.engine) {
			continue
		}
		if b := h.run(ctx, f); b != nil {
			return b
		}
	}
	return nil
}

// startRest starts, in parallel and in the background, every agent found that is
// not running: none of them delays or breaks the one that runs already. The
// group is done once these starts are.
func (h *agentHost) startRest(ctx context.Context) *sync.WaitGroup {
	batch := &sync.WaitGroup{}
	for _, f := range h.candidates() {
		if !h.claim(f.engine) {
			continue
		}
		batch.Add(1)
		go func() {
			defer batch.Done()
			if b := h.run(ctx, f); b != nil && h.attach != nil {
				h.attach(ctx, b)
			}
		}()
	}
	return batch
}

// watch looks again for agents every minute: a new install is started, a failed
// one is tried again.
func (h *agentHost) watch(ctx context.Context) {
	t := time.NewTicker(agentsLookEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			h.startRest(ctx)
		}
	}
}

// stop stops every agent, once the starts under way have ended (their context is
// cancelled by then).
func (h *agentHost) stop() {
	h.mu.Lock()
	h.stopped = true
	h.mu.Unlock()
	h.starting.Wait()
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, s := range h.status {
		if s.back != nil {
			if err := s.back.Stop(); err != nil {
				h.logf("stopping %s: %v", s.back.ID(), err)
			}
		}
	}
}

// missing says an agent that may hold sessions is not running, so a listing of
// the running ones is not the whole of them.
func (h *agentHost) missing() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	for engine, s := range h.status {
		if s.state != agentReady && (engine == h.paired || slices.Contains(h.file.Ran, engine)) {
			return true
		}
	}
	return false
}

// setDefault persists the user's choice; false for an agent that is not ready.
func (h *agentHost) setDefault(engine string) (bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s := h.status[engine]; s == nil || s.state != agentReady {
		return false, nil
	}
	before := h.file.Default
	h.file.Default = engine
	if err := h.saveLocked(); err != nil {
		h.file.Default = before
		return true, err
	}
	return true, nil
}

// agentInfo is one row of agents.list (PROTOCOL.md §6).
type agentInfo struct {
	Engine  string `json:"engine"`
	Name    string `json:"name"`
	Backend string `json:"backend,omitempty"`
	Version string `json:"version,omitempty"`
	Default bool   `json:"default"`
	State   string `json:"state"`
	Detail  string `json:"detail,omitempty"`
	Skill   bool   `json:"skill"`
}

// list is the agents found, in agentOrder. def is the engine of the backend that
// is the default now.
func (h *agentHost) list(def string) []agentInfo {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := []agentInfo{}
	for _, engine := range agentOrder {
		s := h.status[engine]
		if s == nil {
			continue
		}
		info := agentInfo{Engine: engine, Name: agentName(engine), Version: s.version, State: s.state, Detail: s.detail, Default: engine == def, Skill: s.skill}
		if s.back != nil {
			info.Backend = s.back.ID()
		}
		out = append(out, info)
	}
	return out
}
