package awayreview

import (
	"context"
	"strings"
	"testing"
)

func TestManagerExplanationUsesOnlyLiveChoices(t *testing.T) {
	s, _, q := reviewFixture(t, map[string]string{"Hotel receipt.txt": "Receipt", "Hotel receipt copy.txt": "Receipt"})
	pref := "Keep trips together"
	s.host.Choices = func(context.Context, string, string, Scope, string) Choices { return Choices{Convention: pref} }
	a := fileNamed(t, s, q, "Hotel receipt.txt")
	b := fileNamed(t, s, q, "Hotel receipt copy.txt")
	why := func() string {
		advice := inspectFile(t, s, a)[0].Advice
		return advice.Title + strings.Join(advice.Reasons, " ")
	}
	if !strings.Contains(why(), pref) || !strings.Contains(why(), "Hotel receipt copy.txt") {
		t.Fatal(why())
	}
	pref = ""
	change(t, s, a, FileEdit{Action: "correct", Field: "category", Value: "Travel"})
	change(t, s, a, FileEdit{Action: "reject", Peer: b.Ref})
	if !strings.Contains(why(), "Travel") || strings.Contains(why(), "together") || strings.Contains(why(), "copy.txt") {
		t.Fatal(why())
	}
}
