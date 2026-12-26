package main

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"galopin/internal/backend"
)

// Answers to session_send: a session that messages another it did not spawn
// gets the final message of the turn that takes its message, once.

func (r *coordRig) send(from, to, text string) string {
	r.t.Helper()
	out, err := r.call(from, "session_send", map[string]any{"target": to, "text": text})
	if err != nil {
		r.t.Fatal(err)
	}
	return out
}

// lastSent is the last message another session sent to id, as galopin prompted it.
func (r *coordRig) lastSent(id, from string) backend.Prompt {
	r.t.Helper()
	ps := r.prompts()
	for i := len(ps) - 1; i >= 0; i-- {
		if p := ps[i]; p.session == id && p.prompt.SentBy != nil && p.prompt.SentBy.SessionID == from {
			return p.prompt
		}
	}
	r.t.Fatalf("no message from %s to %s", from, id)
	return backend.Prompt{}
}

// userMessage plays the engine putting a message into a session.
func (r *coordRig) userMessage(id, msgID string, p backend.Prompt, created time.Time) {
	r.t.Helper()
	r.ev(id, backend.Event{Kind: backend.EventMessage, Message: &backend.Message{ID: msgID, Role: "user", CreatedAt: created, SentBy: p.SentBy}})
}

var msgSeq int

func (r *coordRig) arrive(id, from string) string {
	r.t.Helper()
	msgSeq++
	msgID := fmt.Sprintf("u%d", msgSeq)
	r.userMessage(id, msgID, r.lastSent(id, from), time.Now())
	return msgID
}

func (r *coordRig) wrote(id, text string) {
	r.t.Helper()
	msgSeq++
	msgID := fmt.Sprintf("a%d", msgSeq)
	r.ev(id, backend.Event{Kind: backend.EventMessage, Message: &backend.Message{ID: msgID, Role: "assistant", CreatedAt: time.Now()}})
	r.ev(id, backend.Event{Kind: backend.EventPart, Part: &backend.Part{ID: msgID + "_p", MessageID: msgID, Role: "assistant", Type: backend.PartText, Text: text}})
}

// answerTurn plays the turn a message starts in an idle session.
func (r *coordRig) answerTurn(id, from, final string) {
	r.t.Helper()
	r.arrive(id, from)
	r.status(id, backend.StatusBusy)
	r.wrote(id, final)
	r.status(id, backend.StatusIdle)
}

// deliveries is what galopin delivered to id from other sessions' answers.
func (r *coordRig) deliveries(id string) []backend.Prompt {
	var out []backend.Prompt
	for _, p := range r.prompts() {
		if p.session == id && (strings.Contains(p.prompt.Preface, answerPreface) || strings.Contains(p.prompt.Preface, reportPreface)) {
			out = append(out, p.prompt)
		}
	}
	return out
}

func (r *coordRig) freed(id string) {
	r.t.Helper()
	r.status(id, backend.StatusBusy)
	r.status(id, backend.StatusIdle)
}

func (r *coordRig) wantOne(id string, want ...string) backend.Prompt {
	r.t.Helper()
	got := r.deliveries(id)
	if len(got) != 1 {
		r.t.Fatalf("deliveries to %s = %d, want 1: %+v", id, len(got), got)
	}
	for _, w := range want {
		if !strings.Contains(got[0].Text, w) {
			r.t.Errorf("delivery to %s lacks %q: %q", id, w, got[0].Text)
		}
	}
	return got[0]
}

func (r *coordRig) wantNone(id string) {
	r.t.Helper()
	if got := r.deliveries(id); len(got) != 0 {
		r.t.Fatalf("deliveries to %s = %+v, want none", id, got)
	}
}

func (r *coordRig) restart() *agentTools {
	r.t.Helper()
	at := newAgentTools(r.mc, r.mc.agentTools.host)
	at.async = func(f func()) { f() }
	at.attachState(r.stateDir)
	r.mc.agentTools = at
	r.cb.SetToolHandler(at.handle)
	return at
}

func TestAnswerComesBackOnce(t *testing.T) {
	r := reportRig(t)
	out := r.send("caller", "peer", "what is the build doing?")
	if !strings.Contains(out, `"answerComesBack":true`) {
		t.Errorf("result = %q", out)
	}
	if a := r.asks(); len(a) != 1 || a[0].Metadata["answerComesBack"] != true {
		t.Errorf("card = %+v", a)
	}
	if p := r.lastSent("peer", "caller"); !strings.Contains(p.Preface, "do not send the answer with session_send") {
		t.Errorf("preface = %q", p.Preface)
	}
	r.answerTurn("peer", "caller", "It is green.")
	p := r.wantOne("caller", "Answer from Peer (session peer):\n\nIt is green.")
	if p.SentBy.SessionID != "peer" || p.SentBy.Hop != 1 || p.Preface != answerPreface {
		t.Errorf("delivery = %+v %q", p.SentBy, p.Preface)
	}
	r.freed("caller")
	// The person goes on in the peer: that is not the caller's.
	r.status("peer", backend.StatusBusy)
	r.userMessage("peer", "typed", backend.Prompt{}, time.Now())
	r.wrote("peer", "Something private.")
	r.status("peer", backend.StatusIdle)
	r.wantOne("caller")
	if n := r.mc.agentTools.delegateCount(); n != 0 {
		t.Errorf("records left = %d", n)
	}
}

func TestEverySenderGetsItsOwnAnswer(t *testing.T) {
	r := reportRig(t)
	r.send("caller", "peer", "one")
	r.send("other", "peer", "two")
	r.answerTurn("peer", "caller", "For the first.")
	r.wantOne("caller", "For the first.")
	r.wantNone("other")
	r.answerTurn("peer", "other", "For the second.")
	r.wantOne("other", "For the second.")
	r.wantOne("caller")
}

func TestAQueuedMessageIsAnsweredByTheTurnThatRunsIt(t *testing.T) {
	r := reportRig(t)
	r.status("peer", backend.StatusBusy)
	r.send("caller", "peer", "queued")
	r.wrote("peer", "Still on the old work.")
	r.status("peer", backend.StatusIdle)
	r.wantNone("caller")
	r.answerTurn("peer", "caller", "Now yours.")
	r.wantOne("caller", "Now yours.")
}

func TestAMessageFoldedIntoARunningTurnIsAnsweredByIt(t *testing.T) {
	r := reportRig(t)
	r.status("peer", backend.StatusBusy)
	r.send("caller", "peer", "steer")
	r.arrive("peer", "caller")
	r.wrote("peer", "Both done.")
	r.status("peer", backend.StatusIdle)
	r.wantOne("caller", "Both done.")
}

func TestATurnWithNoTextDoesNotSendAnOlderOne(t *testing.T) {
	r := reportRig(t)
	r.status("peer", backend.StatusBusy)
	r.wrote("peer", "An older answer.")
	r.status("peer", backend.StatusIdle)
	r.send("caller", "peer", "and now?")
	r.arrive("peer", "caller")
	r.freed("peer")
	p := r.wantOne("caller", "(finished with no message)")
	if strings.Contains(p.Text, "older") {
		t.Errorf("stale text sent: %q", p.Text)
	}
}

func TestTheAnswerWaitsForBackgroundWork(t *testing.T) {
	r, ts := committeeRig(t)
	r.send("caller", "peer", "build it")
	r.arrive("peer", "caller")
	r.status("peer", backend.StatusBusy)
	r.background("peer", 1, 0)
	r.wrote("peer", "Waiting for the build.")
	r.status("peer", backend.StatusIdle)
	r.wantNone("caller")
	r.background("peer", 0, 0)
	r.status("peer", backend.StatusBusy)
	r.wrote("peer", "Build passed.")
	r.status("peer", backend.StatusIdle)
	r.wantOne("caller", "Build passed.")

	// a subagent, with no turn following it
	r.freed("caller")
	r.addSession(r.w1, "psub", "Sub", "peer")
	r.send("caller", "peer", "again")
	r.arrive("peer", "caller")
	r.status("peer", backend.StatusBusy)
	r.status("psub", backend.StatusBusy)
	r.wrote("peer", "Asked a subagent.")
	r.status("peer", backend.StatusIdle)
	if n := len(r.deliveries("caller")); n != 1 {
		t.Fatalf("answered with a subagent running: %d", n)
	}
	r.status("psub", backend.StatusIdle)
	for _, f := range ts.fns {
		f()
	}
	if got := r.deliveries("caller"); len(got) != 2 || !strings.Contains(got[1].Text, "Asked a subagent.") {
		t.Fatalf("deliveries = %+v", got)
	}
}

func TestAFailedTurnIsSaidToTheSender(t *testing.T) {
	r := reportRig(t)
	r.send("caller", "peer", "try")
	r.arrive("peer", "caller")
	r.status("peer", backend.StatusBusy)
	r.ev("peer", backend.Event{Kind: backend.EventError, ErrorMessage: "provider down"})
	r.status("peer", backend.StatusIdle)
	p := r.wantOne("caller", "Peer (session peer) failed before it answered: provider down")
	if p.Preface != answerPreface || p.SentBy.Hop != 1 {
		t.Errorf("delivery = %+v %q", p.SentBy, p.Preface)
	}
}

func TestAnErrorOfAnEarlierTurnDoesNotLeak(t *testing.T) {
	r := reportRig(t)
	r.status("peer", backend.StatusBusy)
	r.send("caller", "peer", "queued")
	r.ev("peer", backend.Event{Kind: backend.EventError, ErrorMessage: "not yours"})
	r.status("peer", backend.StatusIdle)
	r.answerTurn("peer", "caller", "Fine.")
	p := r.wantOne("caller", "Fine.")
	if strings.Contains(p.Text, "not yours") {
		t.Errorf("leaked: %q", p.Text)
	}
}

func TestAStopSendsNoAnswer(t *testing.T) {
	for _, taken := range []bool{false, true} {
		r := reportRig(t)
		r.status("peer", backend.StatusBusy)
		r.send("caller", "peer", "stop me")
		if taken {
			r.arrive("peer", "caller")
		}
		r.mc.agentTools.noteStopped("peer")
		r.status("peer", backend.StatusIdle)
		// the next turn is the person's
		r.status("peer", backend.StatusBusy)
		r.wrote("peer", "Private.")
		r.status("peer", backend.StatusIdle)
		r.wantNone("caller")
		if n := r.mc.agentTools.delegateCount(); n != 0 {
			t.Errorf("taken=%v: records left = %d", taken, n)
		}
	}
}

func TestHopIsCarriedToTheHopLimit(t *testing.T) {
	r := reportRig(t)
	from, to := "caller", "peer"
	for hop := 1; hop <= maxHop+1; hop++ {
		before := len(r.asks())
		r.send(from, to, "your turn")
		a := r.asks()
		if len(a) != before+1 || a[len(a)-1].Metadata["hop"] != hop {
			t.Fatalf("hop %d: cards = %+v", hop, a[before:])
		}
		if hop > maxHop {
			break
		}
		r.answerTurn(to, from, "mine")
		// the answer arrives in the sender, at the message's hop
		p := r.lastSent(from, to)
		if p.SentBy.Hop != hop {
			t.Fatalf("answer hop = %d, want %d", p.SentBy.Hop, hop)
		}
		r.arrive(from, to)
		r.status(from, backend.StatusBusy)
		r.status(from, backend.StatusIdle)
		// the answer itself asked for none
		if n := r.mc.agentTools.delegateCount(); n != 0 {
			t.Fatalf("an answer left %d record(s)", n)
		}
	}
}

func TestADelegateIsAnsweredByItsSpawner(t *testing.T) {
	r := reportRig(t)
	child := r.spawn(map[string]any{})
	r.finishTurn(child, "Started.")
	r.freed("caller")
	r.send(child, "caller", "which branch?")
	r.answerTurn("caller", child, "main")
	r.wantOne(child, "Answer from Caller (session caller):\n\nmain")
}

func TestASpawnerAndAPeerWaitingOnOneDelegate(t *testing.T) {
	r := reportRig(t)
	child := r.spawn(map[string]any{})
	r.status(child, backend.StatusBusy)
	r.send("peer", child, "a question")
	r.wrote(child, "For the spawner.")
	r.status(child, backend.StatusIdle)
	r.wantOne("caller", "For the spawner.")
	r.wantNone("peer")
	r.freed("caller")
	r.answerTurn(child, "peer", "For the peer.")
	r.wantOne("peer", "For the peer.")
	r.wantOne("caller")
}

func TestACommitteeDoesNotAbsorbAnOutsidersAnswer(t *testing.T) {
	r, _ := committeeRig(t)
	ids, _, err := r.committee(map[string]any{"title": "Q", "question": "?", "profiles": []string{"", ""}})
	if err != nil {
		t.Fatal(err)
	}
	r.send("peer", ids[0], "and for me?")
	r.answerTurn(ids[0], "peer", "Forty two.")
	r.wantOne("peer", "Answer from", "Forty two.")
	r.wantNone("caller")
	r.finishTurn(ids[1], "Seven.")
	r.wantOne("caller", "2 of 2 members answered.", "Forty two.")
}

func TestAQueuedAnswerSurvivesARestart(t *testing.T) {
	r := reportRig(t)
	r.send("caller", "peer", "q")
	r.status("caller", backend.StatusBusy)
	r.answerTurn("peer", "caller", "kept")
	r.restart()
	r.status("caller", backend.StatusIdle)
	r.wantOne("caller", "kept")
}

// inTranscript is a message the target got while nobody was watching.
func (r *coordRig) inTranscript(id, from string) {
	r.t.Helper()
	p := r.lastSent(id, from)
	r.say(id, "user", p.Text, time.Now())
	r.cb.mu.Lock()
	defer r.cb.mu.Unlock()
	t := r.cb.transcripts[id]
	t[len(t)-1].Message.SentBy = p.SentBy
}

func TestATurnFinishedWhileDownIsAnswered(t *testing.T) {
	r := reportRig(t)
	r.send("caller", "peer", "q")
	r.inTranscript("peer", "caller")
	r.say("peer", "assistant", "done in the dark", time.Now())
	at := r.restart()
	at.recover(context.Background())
	r.wantOne("caller", "done in the dark")
	at.recover(context.Background())
	r.wantOne("caller")
}

func TestAnUntakenAskOutlivesARestart(t *testing.T) {
	r := reportRig(t)
	r.send("caller", "peer", "q")
	at := r.restart()
	at.recover(context.Background())
	r.wantNone("caller")
	r.answerTurn("peer", "caller", "late")
	r.wantOne("caller", "late")
}

func TestAReplayedOldMessageTakesNoNewAsk(t *testing.T) {
	r := reportRig(t)
	r.send("caller", "peer", "q")
	r.userMessage("peer", "old", r.lastSent("peer", "caller"), t0)
	r.freed("peer")
	r.wantNone("caller")
	r.answerTurn("peer", "caller", "the new one")
	r.wantOne("caller", "the new one")
}

func TestADeletedTargetIsSaidToItsAskers(t *testing.T) {
	r := reportRig(t)
	r.send("caller", "peer", "q")
	r.send("caller", "peer", "q again")
	if _, operr := r.mc.opUserSessionDelete(context.Background(), []byte(`{"sessionId":"peer"}`)); operr != nil {
		t.Fatal(operr)
	}
	p := r.wantOne("caller", "Peer (session peer) was deleted before it answered.")
	if strings.Count(p.Text, "deleted") != 1 || p.Preface != answerPreface {
		t.Errorf("delivery = %q %q", p.Text, p.Preface)
	}
}

func TestACleanedUpTargetIsSaidToItsAskers(t *testing.T) {
	r := reportRig(t)
	child := r.spawn(map[string]any{"report": false})
	r.status(child, backend.StatusBusy)
	r.send("peer", child, "q")
	if _, err := r.call("caller", "session_cleanup", map[string]any{"target": child}); err != nil {
		t.Fatal(err)
	}
	r.wantOne("peer", "was deleted before it answered.")
}

func TestADeletedAskerIsForgotten(t *testing.T) {
	r := reportRig(t)
	r.send("caller", "peer", "q")
	if _, operr := r.mc.opUserSessionDelete(context.Background(), []byte(`{"sessionId":"caller"}`)); operr != nil {
		t.Fatal(operr)
	}
	if n := r.mc.agentTools.delegateCount(); n != 0 {
		t.Fatalf("records left = %d", n)
	}
}

func TestADeletedSpawnerLeavesTheOthersWaiting(t *testing.T) {
	r := reportRig(t)
	child := r.spawn(map[string]any{})
	r.send("peer", child, "q")
	if _, operr := r.mc.opUserSessionDelete(context.Background(), []byte(`{"sessionId":"caller"}`)); operr != nil {
		t.Fatal(operr)
	}
	r.answerTurn(child, "peer", "still here")
	r.wantOne("peer", "still here")
}

func TestARefusedSendWaitsForNothing(t *testing.T) {
	r := reportRig(t)
	r.cb.refuse = map[string]error{"peer": errors.New("no")}
	if _, err := r.call("caller", "session_send", map[string]any{"target": "peer", "text": "q"}); err == nil {
		t.Fatal("sent")
	}
	if n := r.mc.agentTools.delegateCount(); n != 0 {
		t.Fatalf("records left = %d", n)
	}
}

func TestASubagentSenderGetsNoAnswer(t *testing.T) {
	r := reportRig(t)
	r.addSession(r.w1, "sub", "Sub", "caller")
	out := r.send("sub", "peer", "q")
	if strings.Contains(out, "answerComesBack") || r.mc.agentTools.delegateCount() != 0 {
		t.Errorf("result = %q, records = %d", out, r.mc.agentTools.delegateCount())
	}
	cards := r.asks()
	if slices.ContainsFunc(cards, func(a backend.PermissionRequest) bool { return a.Metadata["answerComesBack"] != nil }) {
		t.Errorf("cards = %+v", cards)
	}
}
