package main

// "plan" and "build" on an engine with no mode of that name (backend.OwnModes): the
// word is a matter of the permission mode. Plan is Deny, which galopin itself holds
// by refusing every change.

import (
	"context"
	"fmt"

	"galopin/internal/backend"
	"galopin/internal/permrules"
)

// planSessionsFile is where an ACP engine's sessions on Plan are kept.
const planSessionsFile = "galopin-plan-sessions.json"

// selectorWord says mode is "plan" or "build" and the session's engine lacks it.
func (mc *machine) selectorWord(ctx context.Context, dir, sessionID, mode string) (bool, error) {
	own, ok := mc.back.(backend.OwnModes)
	if !ok || (mode != "plan" && mode != "build") {
		return false, nil
	}
	return own.LacksMode(ctx, dir, sessionID, mode)
}

func (mc *machine) holdOnPlan(ctx context.Context, dir, sessionID string) error {
	rh, ok := mc.ruleHost()
	if !ok {
		return opErrf("unsupported", "this computer's agent has no plan mode")
	}
	if root := mc.mat.RootOf(sessionID); root != sessionID {
		return opErrf("invalid", "a subagent follows its root: set the mode on session %s", root)
	}
	if err := rh.SetPermissionMode(ctx, dir, sessionID, permrules.Deny); err != nil {
		return err
	}
	mc.audit.permissionMode(sessionID, string(permrules.Deny))
	mc.rejectTreePending(dir, sessionID)
	return nil
}

// createSession is CreateSession, with a session asked for in plan put on Plan
// before anything can run in it. One that cannot be is deleted.
func (mc *machine) createSession(ctx context.Context, dir string, opts backend.CreateSessionOptions) (backend.Session, error) {
	s, err := mc.back.CreateSession(ctx, dir, opts)
	if err != nil || opts.ModeID != "plan" {
		return s, err
	}
	lacks, err := mc.selectorWord(ctx, dir, s.ID, opts.ModeID)
	// An engine with a plan mode that did not take it is in another mode: hold it too.
	// opencode (no OwnModes) reports the mode as asked.
	_, own := mc.back.(backend.OwnModes)
	if err == nil && (lacks || own && s.ModeID != "plan") {
		if err = mc.holdOnPlan(ctx, dir, s.ID); err == nil {
			s.PermissionMode = string(permrules.Deny)
		}
	}
	if err != nil {
		if derr := mc.back.DeleteSession(ctx, dir, s.ID); derr != nil {
			logf("warning: the session %s, which could not be put on Plan, was not deleted: %v", s.ID, derr)
		}
		return backend.Session{}, fmt.Errorf("no session was created, it could not be put on Plan: %w", err)
	}
	return s, nil
}

// setSessionMode is SetMode, except for a word the engine lacks. "build" only ever
// lifts Plan to Ask, after putting the engine back in its own safe mode.
func (mc *machine) setSessionMode(ctx context.Context, dir, sessionID, mode string) (backend.Session, error) {
	lacks, err := mc.selectorWord(ctx, dir, sessionID, mode)
	if err != nil {
		return backend.Session{}, err
	}
	if !lacks {
		return mc.back.SetMode(ctx, dir, sessionID, mode)
	}
	if mode == "plan" {
		if err := mc.holdOnPlan(ctx, dir, sessionID); err != nil {
			return backend.Session{}, err
		}
		return mc.back.GetSession(ctx, dir, sessionID)
	}
	s, err := mc.back.GetSession(ctx, dir, sessionID)
	if err != nil {
		return s, err
	}
	if safe := mc.back.(backend.OwnModes).SafeMode(); safe != "" && s.ModeID != "" && s.ModeID != safe {
		if s, err = mc.back.SetMode(ctx, dir, sessionID, safe); err != nil {
			return s, err
		}
	}
	if rh, ok := mc.ruleHost(); ok && mc.mat.RootOf(sessionID) == sessionID && rh.PermissionMode(sessionID) == permrules.Deny {
		if err := rh.SetPermissionMode(ctx, dir, sessionID, permrules.Ask); err != nil {
			return backend.Session{}, err
		}
		mc.audit.permissionMode(sessionID, string(permrules.Ask))
	}
	return s, nil
}
