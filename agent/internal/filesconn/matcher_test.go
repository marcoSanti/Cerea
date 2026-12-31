package filesconn

import (
	"os"
	"path/filepath"
	"testing"
)

func TestMatcherJudgesLinksHardLinksAndBrokenLinks(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	at := func(p string) string { return filepath.Join(root, filepath.FromSlash(p)) }
	for _, d := range []string{"state", "plain/deep", "holds"} {
		if err := os.MkdirAll(at(d), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	for _, f := range []string{"state/token", "plain/deep/a", "holds/own.json", "holds/b"} {
		if err := os.WriteFile(at(f), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for name, to := range map[string]string{
		"plain/deep/link": "state/token", "plain/dirlink": "state",
		"loop": "loop", "dangling": "nowhere",
	} {
		if err := os.Symlink(at(to), at(name)); err != nil {
			t.Skip("no links here")
		}
	}
	own := []string{at("state"), at("holds/own.json"), at("holds/later.json")}
	check := func(want bool, paths ...string) {
		t.Helper()
		judge := Matcher(own, root)
		for _, p := range paths {
			if got := judge(at(p)); got != want {
				t.Errorf("%s = %v, want %v", p, got, want)
			}
		}
	}
	check(true, "state", "state/token", "state/absent", "holds/own.json", "holds/later.json",
		"plain/deep/link", "plain/dirlink", "plain/dirlink/token")
	check(false, "plain", "plain/deep/a", "plain/deep/absent", "holds/b",
		"loop", "loop/below", "dangling", "dangling/below")

	if err := os.Link(at("holds/own.json"), at("plain/deep/hard")); err != nil {
		t.Skip("no hard links here")
	}
	check(true, "plain/deep/hard")
}
