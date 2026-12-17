package main

import (
	"bufio"
	"context"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
)

// The desktop app opens the sign-in page in its own window: with GALOPIN_NO_BROWSER=1 the loopback
// flow prints `authorize-url: <url>` and opens nothing, and the redirect to its listener still
// completes the sign-in.
func TestLoopbackFlowPrintsTheAuthorizeURLForTheDesktopApp(t *testing.T) {
	t.Setenv(noBrowserEnv, "1")
	idp := newFakeIdP(t, autheliaScopes, withRefresh, true)
	doc, err := fetchDiscovery(context.Background(), idp.srv.URL)
	if err != nil {
		t.Fatal(err)
	}

	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	real := os.Stderr
	os.Stderr = w
	t.Cleanup(func() { os.Stderr = real })

	type result struct {
		tokens *tokenSet
		err    error
	}
	done := make(chan result, 1)
	go func() {
		tok, err := runLoopbackFlow(context.Background(), doc, "opencode-enrollment")
		done <- result{tok, err}
	}()

	var authURL string
	sc := bufio.NewScanner(r)
	for sc.Scan() {
		if rest, ok := strings.CutPrefix(sc.Text(), "authorize-url: "); ok {
			authURL = rest
			break
		}
		if strings.Contains(sc.Text(), "opening your browser") {
			t.Fatalf("the system browser was announced: %q", sc.Text())
		}
	}
	os.Stderr = real
	if authURL == "" {
		t.Fatal("no authorize-url line was printed")
	}
	u, err := url.Parse(authURL)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	cb := q.Get("redirect_uri") + "?code=abc&state=" + url.QueryEscape(q.Get("state"))
	resp, err := http.Get(cb)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	got := <-done
	if got.err != nil || got.tokens == nil {
		t.Fatalf("sign-in did not complete: %v", got.err)
	}
}
