package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"galopin/internal/fsutil"
)

// A pairing code (PROTOCOL.md §4): the user's own signed-in Cerea puts one in the command under
// "Pair a computer", and a hello carrying it needs no Confirm. It is a secret: never printed or
// logged.

const (
	pairCodeEnv      = "GALOPIN_PAIR_CODE"
	pairCodeFileName = "pairing-code"
)

var pairCodeFormat = regexp.MustCompile(`^cerea_pc_[A-Za-z0-9_-]{43}$`)

// takePairCode reads the code from the environment and removes it at once, so that nothing this
// process starts (an agent, a terminal, an MCP server) inherits it. A malformed value counts as
// none.
func takePairCode() string {
	code := strings.TrimSpace(os.Getenv(pairCodeEnv))
	_ = os.Unsetenv(pairCodeEnv)
	if code != "" && !pairCodeFormat.MatchString(code) {
		logf("warning: %s is not a pairing code (copy the whole command again): ignored", pairCodeEnv)
		return ""
	}
	return code
}

func pairCodePath(credsPath string) string {
	return filepath.Join(filepath.Dir(credsPath), pairCodeFileName)
}

// savePairCode keeps the code beside the credentials for 'run' to send, or with no code removes one
// an earlier enrolment left. It reports whether a code is kept.
func savePairCode(credsPath, code string) bool {
	path := pairCodePath(credsPath)
	if code == "" {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			logf("warning: could not remove the old pairing code: %v", err)
		}
		return false
	}
	if err := fsutil.WriteFileAtomic(path, []byte(code+"\n"), 0o600); err != nil {
		logf("warning: could not keep the pairing code: %v", err)
		// An older one must not be left for 'run' to send.
		savePairCode(credsPath, "")
		return false
	}
	return true
}

// pairCodeSender is what 'run' of an agent machine sends in its hello until it has been welcomed.
// The link calls both methods from its one connection goroutine.
type pairCodeSender struct {
	credsPath string
	code      string
}

// newPairCodeSender takes the code from the environment (fromEnv, already read) or else from the
// file 'enroll' kept.
func newPairCodeSender(credsPath, fromEnv string) *pairCodeSender {
	s := &pairCodeSender{credsPath: credsPath, code: fromEnv}
	if s.code == "" {
		body, _ := os.ReadFile(pairCodePath(credsPath))
		if code := strings.TrimSpace(string(body)); pairCodeFormat.MatchString(code) {
			s.code = code
		}
	}
	return s
}

// welcomed forgets the code: Cerea has read the hello that carried it.
func (s *pairCodeSender) welcomed() {
	s.code = ""
	savePairCode(s.credsPath, "")
}

// pairCodeNote is what enroll says instead of asking for a Confirm when it kept a code.
const pairCodeNote = "It needs no confirmation if galopin starts within 10 minutes of copying the command; otherwise confirm it under Computers."
