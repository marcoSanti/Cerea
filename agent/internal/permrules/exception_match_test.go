package permrules

import "testing"

func TestMatchExceptionKnowsOnlyTheStar(t *testing.T) {
	for _, c := range []struct {
		s, pattern string
		want       bool
	}{
		{"https://a.test/?q=1", "https://a.test/?q=1", true},
		{"https://a.test@b.test/", "https://a.test?b.test/", false},
		{"which go?", "which go?", true},
		{"which got", "which go?", false},
		{"/srv/data/a", "/srv/data/*", true},
		{"/srv/dat/a", "/srv/dat?/*", false},
		{"anything", "*", true},
		{"git status", "git *", true},
		{`printf 'a/n'`, `printf 'a\n'`, false},
	} {
		if got := MatchException(c.s, c.pattern); got != c.want {
			t.Errorf("MatchException(%q, %q) = %v, want %v", c.s, c.pattern, got, c.want)
		}
	}
}
