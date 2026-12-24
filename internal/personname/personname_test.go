package personname

import "testing"

func TestSameAndAlike(t *testing.T) {
	for _, c := range []struct {
		a, b        string
		same, alike bool
	}{
		{"Dana Kim", " dana  KIM ", true, true},
		{"José", "Jose", true, true},
		{"Dana Kim", "Kim, Dana", false, true},
		{"Dana Kim", "Dana", false, false},
		{"김 다나", "김다나", true, false},
		{"", "", false, false},
	} {
		if Same(c.a, c.b) != c.same || Alike(c.a, c.b) != c.alike {
			t.Errorf("%q and %q: same %v, alike %v", c.a, c.b, Same(c.a, c.b), Alike(c.a, c.b))
		}
	}
}

func TestSplit(t *testing.T) {
	for name, want := range map[string][2]string{
		"Dana Kim": {"Dana", "Kim"}, "Dana": {"Dana", ""}, "Dana van der Berg": {"Dana van der Berg", ""}, "김 다나": {"다나", "김"}, "김다나": {"김다나", ""},
	} {
		if given, family := Split(name); given != want[0] || family != want[1] {
			t.Errorf("Split(%q) = %q, %q", name, given, family)
		}
	}
}
