package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

var testPairCode = "cerea_pc_" + strings.Repeat("a", 43)

func keptPairCode(t *testing.T, creds string) string {
	t.Helper()
	body, err := os.ReadFile(pairCodePath(creds))
	if os.IsNotExist(err) {
		return ""
	}
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(body))
}

func enrollSaying(t *testing.T, args []string) string {
	t.Helper()
	var err error
	said := captureStderr(t, func() { err = runEnroll(args) })
	if err != nil {
		t.Fatalf("enroll: %v\n%s", err, said)
	}
	return said
}

func TestEnrollKeepsThePairCodeBesideTheCredentials(t *testing.T) {
	srv := fakeEnrollServer(t)
	creds := filepath.Join(t.TempDir(), "credentials.json")

	t.Setenv(pairCodeEnv, testPairCode)
	said := enrollSaying(t, enrollArgs(srv.URL, creds))
	if _, ok := os.LookupEnv(pairCodeEnv); ok {
		t.Error("the code stayed in the environment")
	}
	if got := keptPairCode(t, creds); got != testPairCode {
		t.Errorf("kept code = %q", got)
	}
	if info, err := os.Stat(pairCodePath(creds)); err == nil && runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v", info.Mode().Perm())
	}
	if !strings.Contains(said, pairCodeNote) || strings.Contains(said, "confirm this machine") || strings.Contains(said, testPairCode) {
		t.Errorf("said:\n%s", said)
	}

	// Enrolling again without one removes it, and asks for the Confirm again.
	said = enrollSaying(t, enrollArgs(srv.URL, creds))
	if got := keptPairCode(t, creds); got != "" {
		t.Errorf("a leftover code stayed: %q", got)
	}
	if strings.Contains(said, pairCodeNote) || !strings.Contains(said, "confirm this machine") {
		t.Errorf("said:\n%s", said)
	}
}

func TestConnectorsEnrollKeepsNoPairCode(t *testing.T) {
	srv := fakeEnrollServer(t)
	creds := filepath.Join(t.TempDir(), "credentials.json")
	if !savePairCode(creds, testPairCode) {
		t.Fatal("setup")
	}
	t.Setenv(pairCodeEnv, testPairCode)
	enrollSaying(t, enrollArgs(srv.URL, creds, "--connectors-only"))
	if got := keptPairCode(t, creds); got != "" {
		t.Errorf("kept code = %q", got)
	}
	if _, ok := os.LookupEnv(pairCodeEnv); ok {
		t.Error("the code stayed in the environment")
	}
}

func TestAFailedEnrollKeepsNoPairCode(t *testing.T) {
	srv := fakeEnrollServer(t)
	creds := filepath.Join(t.TempDir(), "credentials.json")
	t.Setenv(pairCodeEnv, testPairCode)
	// --output is a directory: writing the engine's config fails, after the credentials.
	var err error
	captureStderr(t, func() { err = runEnroll(enrollArgs(srv.URL, creds, "--output", t.TempDir())) })
	if err == nil {
		t.Fatal("enroll succeeded")
	}
	if got := keptPairCode(t, creds); got != "" {
		t.Errorf("kept code = %q", got)
	}
}

// A code an earlier enrolment left goes before the credentials are replaced, so an enrolment that
// fails after writing them leaves none.
func TestAFailedEnrollRemovesAnEarlierPairCode(t *testing.T) {
	srv := fakeEnrollServer(t)
	creds := filepath.Join(t.TempDir(), "credentials.json")
	if !savePairCode(creds, testPairCode) {
		t.Fatal("setup")
	}
	var err error
	captureStderr(t, func() { err = runEnroll(enrollArgs(srv.URL, creds, "--output", t.TempDir())) })
	if err == nil {
		t.Fatal("enroll succeeded")
	}
	if _, statErr := os.Stat(creds); statErr != nil {
		t.Fatalf("the credentials were not saved, so the test proves nothing: %v", statErr)
	}
	if got := keptPairCode(t, creds); got != "" {
		t.Errorf("a leftover code stayed: %q", got)
	}
}

// The container's entrypoint takes the code out of its own environment once enroll has it.
func TestDockerEntrypointDropsThePairCodeBeforeRun(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the entrypoint is a bash script")
	}
	bin := t.TempDir()
	stub := "#!/bin/sh\necho \"$1:${GALOPIN_PAIR_CODE:-none}\" >>\"$SAID\"\n"
	if err := os.WriteFile(filepath.Join(bin, "galopin"), []byte(stub), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct{ args, env []string }{
		"with enroll's flags":               {args: []string{"--issuer", "https://idp.example"}},
		"with addresses in the environment": {env: []string{"GATEWAY_BASE_URL=https://cerea.example"}},
	} {
		t.Run(name, func(t *testing.T) {
			said := filepath.Join(t.TempDir(), "said")
			cmd := exec.Command("bash", append([]string{"packaging/docker-entrypoint.sh", "start"}, c.args...)...)
			cmd.Env = append([]string{"PATH=" + bin + ":" + os.Getenv("PATH"), "HOME=" + t.TempDir(),
				"SAID=" + said, pairCodeEnv + "=" + testPairCode}, c.env...)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("entrypoint: %v\n%s", err, out)
			}
			body, err := os.ReadFile(said)
			if err != nil {
				t.Fatal(err)
			}
			if want := "enroll:" + testPairCode + "\nrun:none\n"; string(body) != want {
				t.Errorf("galopin saw %q, want %q", body, want)
			}
		})
	}
}

func TestAMalformedPairCodeIsIgnoredWithoutBeingPrinted(t *testing.T) {
	srv := fakeEnrollServer(t)
	creds := filepath.Join(t.TempDir(), "credentials.json")
	t.Setenv(pairCodeEnv, "cerea_pc_SECRETvalue")
	said := enrollSaying(t, enrollArgs(srv.URL, creds))
	if strings.Contains(said, "SECRETvalue") || !strings.Contains(said, pairCodeEnv) {
		t.Errorf("said:\n%s", said)
	}
	if got := keptPairCode(t, creds); got != "" {
		t.Errorf("kept code = %q", got)
	}
}

func TestRunTakesThePairCodeOutOfTheEnvironment(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv(pairCodeEnv, testPairCode)
	// Fails on the missing pairing, after the code has been taken.
	captureStderr(t, func() { _ = runRun(nil) })
	if _, ok := os.LookupEnv(pairCodeEnv); ok {
		t.Error("the code stayed in the environment")
	}
}

// The hello carries the code until a welcome has arrived, then neither the hello nor the disk does.
// Both ways an agent machine says hello: with its agent, and when the agent would not start.
func TestRunSendsThePairCodeUntilItIsWelcomed(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in agent is a shell script")
	}
	agent := filepath.Join(t.TempDir(), "agent.sh")
	script := `read -r line
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentCapabilities":{}}}'
exec cat >/dev/null
`
	if err := os.WriteFile(agent, []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name, command string
		fromEnv       bool
		backends      int
	}{
		{"with an agent, from the file", "sh " + agent, false, 1},
		{"with an agent, from the environment", "sh " + agent, true, 1},
		{"with no agent to start", "", false, 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			enrollSrv := fakeEnrollServer(t)
			dir := t.TempDir()
			creds := filepath.Join(dir, "credentials.json")
			enrollSaying(t, enrollArgs(enrollSrv.URL, creds))
			opts := &runOptions{credsPath: creds, stateDir: dir, noShim: true, noRefreshModels: true,
				backendKind: "acp", acpCommand: c.command}
			if c.fromEnv {
				opts.pairCode = testPairCode
			} else if !savePairCode(creds, testPairCode) {
				t.Fatal("setup")
			}

			var dials atomic.Int32
			hellos := make(chan map[string]any, 8)
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"pystino-machine.v1"}})
				if err != nil {
					return
				}
				defer conn.CloseNow()
				sc := &e2eServerConn{t: t, conn: conn}
				hellos <- sc.readUntilType("hello")
				switch dials.Add(1) {
				case 1: // dropped before the welcome
				case 2:
					sc.send(map[string]any{"type": "welcome", "deviceId": "dev1", "status": "paired"})
					time.Sleep(200 * time.Millisecond)
				default:
					sc.send(map[string]any{"type": "welcome", "deviceId": "dev1", "status": "paired"})
					<-r.Context().Done()
				}
			}))
			defer srv.Close()
			opts.cerea = srv.URL

			ctx, cancel := context.WithCancel(context.Background())
			done := make(chan error, 1)
			go func() { done <- runAgent(ctx, opts) }()
			for i, want := range []any{testPairCode, testPairCode, nil} {
				select {
				case hello := <-hellos:
					if hello["pairingCode"] != want {
						t.Errorf("hello %d carries %v, want %v", i+1, hello["pairingCode"], want)
					}
					if n := len(hello["backends"].([]any)); n != c.backends {
						t.Errorf("hello %d has %d backends, want %d", i+1, n, c.backends)
					}
				case err := <-done:
					t.Fatalf("run ended early: %v", err)
				case <-time.After(30 * time.Second):
					t.Fatal("run never reached Cerea")
				}
			}
			if got := keptPairCode(t, creds); got != "" {
				t.Errorf("the code stayed on disk: %q", got)
			}
			cancel()
			select {
			case <-done:
			case <-time.After(15 * time.Second):
				t.Fatal("run did not stop")
			}
		})
	}
}

// A connectors machine sends no code, and leaves a kept one where it is.
func TestConnectorsRunSendsNoPairCode(t *testing.T) {
	enrollSrv := fakeEnrollServer(t)
	dir := t.TempDir()
	creds := filepath.Join(dir, "credentials.json")
	enrollSaying(t, enrollArgs(enrollSrv.URL, creds, "--connectors-only"))
	if !savePairCode(creds, testPairCode) {
		t.Fatal("setup")
	}
	hellos := make(chan map[string]any, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"pystino-machine.v1"}})
		if err != nil {
			return
		}
		sc := &e2eServerConn{t: t, conn: conn}
		hellos <- sc.readUntilType("hello")
		sc.send(map[string]any{"type": "welcome", "deviceId": "dev1", "status": "paired"})
		<-r.Context().Done()
	}))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- runAgent(ctx, &runOptions{cerea: srv.URL, credsPath: creds, stateDir: dir, pairCode: testPairCode})
	}()
	select {
	case hello := <-hellos:
		if code, ok := hello["pairingCode"]; ok {
			t.Errorf("hello carries %v", code)
		}
	case err := <-done:
		t.Fatalf("run ended early: %v", err)
	case <-time.After(15 * time.Second):
		t.Fatal("run never reached Cerea")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(15 * time.Second):
		t.Fatal("run did not stop")
	}
	if keptPairCode(t, creds) != testPairCode {
		t.Error("the kept code was removed")
	}
}
