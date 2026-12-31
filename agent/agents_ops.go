package main

// The machine's side of several agents: wiring one that became ready, the hello
// that names them all, and agents.list / agents.setDefault (PROTOCOL.md §6).

import (
	"context"
	"encoding/json"
	"strings"

	"galopin/internal/backend"
	"galopin/internal/link"
	"galopin/internal/policy"
)

// attach wires an agent that became ready while galopin runs, and reconnects so
// Cerea learns of it.
func (mc *machine) attach(ctx context.Context, b backend.Backend) {
	mc.attaching.Lock()
	defer mc.attaching.Unlock()
	// In the set before its events are read: an ask is decided by the backend
	// that owns the session.
	mc.wirePermissions(b)
	mc.wireTools(b)
	mc.mcpSrv.offer(b)
	mc.engines.add(b, mc.agents.rank)
	if mc.wireUsage != nil {
		mc.wireUsage(b)
	}
	if err := mc.mat.AddSource(ctx, b); err != nil {
		logf("warning: could not follow %s: %v", b.ID(), err)
	}
	mc.auditDroppedExceptions(b)
	mc.trackBackend(ctx, b)
	mc.answerPendingOf(ctx, b)
	if mc.lnk != nil {
		mc.lnk.Reconnect()
	}
}

// trackBackend learns the sessions one agent has in the workspaces.
func (mc *machine) trackBackend(ctx context.Context, b backend.Backend) {
	for _, w := range mc.workspaces.List(true) {
		list, _, err := listOf(ctx, b, w.Path)
		if err != nil {
			logf("warning: listing sessions for workspace %q (%s): %v", w.Name, w.Path, err)
			continue
		}
		for _, s := range list {
			mc.mat.SetSource(s.ID, b.ID())
			mc.trackSession(w, s)
		}
	}
}

func (mc *machine) auditDroppedExceptions(b backend.Backend) {
	d, ok := b.(interface{ DroppedBroadExceptions() []string })
	if !ok {
		return
	}
	for _, x := range d.DroppedBroadExceptions() {
		logf("permissions: dropped a saved approval that allowed every edit (%s); it asks again, one file at a time", x)
		if mc.audit != nil {
			sess, perm, _ := strings.Cut(x, " ")
			mc.audit.permissionSavedDropped(sess, perm)
		}
	}
}

func (mc *machine) engineOf(b backend.Backend) string {
	if mc.agents == nil {
		return ""
	}
	return mc.agents.engineOf(b)
}

// hello is buildHello over every running agent, the default first.
func (mc *machine) hello(pol policy.Policy) link.Hello {
	backs := mc.backs()
	h := buildHello(backs[0], pol)
	h.Backends = make([]link.BackendInfo, len(backs))
	for i, b := range backs {
		h.Backends[i] = backendInfo(b)
		h.Backends[i].Engine = mc.engineOf(b)
		if b.Capabilities().AgentTools && pol.AgentToolsAllowed() {
			h.Machine.Capabilities["delegateProfiles"] = true
			h.Machine.Capabilities["relayedCoordination"] = true
			h.Machine.Capabilities["relayedByRule"] = true
		}
	}
	return h
}

// backendArg is the agent an op names by its backend id, the default when it
// names none.
func (mc *machine) backendArg(id string) (backend.Backend, *link.OpError) {
	if id == "" {
		return mc.defaultBack(), nil
	}
	if b, ok := mc.backByID(id); ok {
		return b, nil
	}
	return nil, notFound("backend")
}

type agentsAnswer struct {
	Agents []agentInfo `json:"agents"`
	then   func()
}

// Answered implements link.AfterAnswer.
func (a agentsAnswer) Answered() {
	if a.then != nil {
		a.then()
	}
}

func (mc *machine) agentsAnswer() agentsAnswer {
	if mc.agents == nil {
		return agentsAnswer{Agents: []agentInfo{}}
	}
	return agentsAnswer{Agents: mc.agents.list(mc.engineOf(mc.defaultBack()))}
}

func (mc *machine) opAgentsList() (any, *link.OpError) { return mc.agentsAnswer(), nil }

func (mc *machine) opAgentsSetDefault(args json.RawMessage) (any, *link.OpError) {
	var a struct {
		Engine string `json:"engine"`
	}
	if err := json.Unmarshal(args, &a); err != nil {
		return nil, invalidArgs(err)
	}
	ready := false
	var err error
	if mc.agents != nil && a.Engine != "" {
		ready, err = mc.agents.setDefault(a.Engine)
	}
	if !ready {
		return nil, opErrf("invalid", "that agent is not ready on this computer")
	}
	if err != nil {
		return nil, opErrf("backend", "the default agent could not be saved: %v", err)
	}
	mc.engines.arrange(mc.agents.rank)
	if mc.audit != nil {
		mc.audit.agentsSetDefault(a.Engine)
	}
	res := mc.agentsAnswer()
	res.then = func() {
		if mc.lnk != nil {
			mc.lnk.Reconnect()
		}
	}
	return res, nil
}
