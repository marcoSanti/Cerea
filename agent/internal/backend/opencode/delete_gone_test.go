package opencode

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func deleteFake(t *testing.T, status int, body string) *Backend {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	host, portStr, _ := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))
	port, _ := strconv.Atoi(portStr)
	return New(Config{Hostname: host, Port: port, Password: "x"})
}

// A session opencode no longer has is already deleted: not an error.
func TestDeleteSessionAlreadyGoneSucceeds(t *testing.T) {
	b := deleteFake(t, http.StatusNotFound, `{"_tag":"SessionNotFoundError"}`)
	if err := b.DeleteSession(context.Background(), "/ws", "ses_gone"); err != nil {
		t.Fatalf("a 404 must count as deleted, got %v", err)
	}
}

func TestDeleteSessionOtherErrorsStay(t *testing.T) {
	b := deleteFake(t, http.StatusInternalServerError, `boom`)
	if err := b.DeleteSession(context.Background(), "/ws", "ses_1"); err == nil {
		t.Fatal("a 500 must still be an error")
	}
}
