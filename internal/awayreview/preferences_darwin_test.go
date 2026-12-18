package awayreview

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLearningRequiresExplicitCurrentPreference(t *testing.T) {
	s, scope, q := reviewFixture(t, map[string]string{"Hotel Receipt-1.pdf": "1", "Hotel receipt-2.txt": "Receipt", "Shop receipt.txt": "Receipt", "Hotel receipts.txt": "Receipts"})
	a := fileNamed(t, s, q, "Hotel Receipt-1.pdf")
	b := fileNamed(t, s, q, "Hotel receipt-2.txt")
	correct := FileEdit{Action: "correct", Field: "category", Value: "Travel"}
	change(t, s, a, correct)
	correct.Preference = &Preference{Pattern: "hotel receipt", Suggestion: "Travel"}
	deny := func(q FileRequest) {
		t.Helper()
		q.Edit = &correct
		if _, err := s.Do(t.Context(), "me", Request{Action: "file", Revision: s.revision, File: &q}); !errors.Is(err, ErrChanged) {
			t.Fatal(err)
		}
	}
	deny(b)
	change(t, s, b, FileEdit{Action: "learn"})
	if l := inspectFile(t, s, b)[0].Advice.Learning; !l.Enabled || l.Preview != "hotel receipt" || len(l.Matches) != 0 {
		t.Fatal(l)
	}
	deny(fileNamed(t, s, q, "Shop receipt.txt"))
	change(t, s, b, correct)
	correct.Value = "Wrong"
	deny(b) // conflicting pattern must roll back the correction too
	if d := inspectFile(t, s, b)[0]; d.Corrections["category"] != "Travel" {
		t.Fatal(d)
	}
	for _, name := range []string{"Shop receipt.txt", "Hotel receipts.txt"} {
		if l := inspectFile(t, s, fileNamed(t, s, q, name))[0].Advice.Learning; len(l.Matches) != 0 {
			t.Fatal(l)
		}
	}
	if err := os.WriteFile(filepath.Join(scope.Root.Path, "New Hotel receipt.txt"), []byte("Receipt"), 0600); err != nil {
		t.Fatal(err)
	}
	reviewAgain(t, s, scope, "new", true)
	c := fileNamed(t, s, q, "New Hotel receipt.txt")
	advice := func() *Advice { return inspectFile(t, s, c)[0].Advice }
	if !strings.Contains(advice().Title, "Travel") || len(advice().Learning.Matches) != 1 {
		t.Fatal(advice())
	}
	id := advice().Learning.Matches[0].ID
	change(t, s, c, FileEdit{Action: "revise", Preference: &Preference{ID: id, Pattern: "hotel receipt", Suggestion: "Trips"}})
	if !strings.Contains(advice().Title, "Trips") || !strings.Contains(inspectFile(t, s, fileNamed(t, s, q, "Hotel Receipt-1.pdf"))[0].Advice.Title, "Travel") {
		t.Fatal(advice())
	}
	change(t, s, c, FileEdit{Action: "stop-learning"})
	s = New(s.db, s.resolve, s.host)
	defer s.Close()
	if advice().Learning.Enabled || strings.Contains(advice().Title, "Trips") {
		t.Fatal(advice())
	}
	change(t, s, c, FileEdit{Action: "learn"})
	if !strings.Contains(advice().Title, "Trips") {
		t.Fatal(advice())
	}
	change(t, s, c, FileEdit{Action: "forget-preference", Preference: &Preference{ID: id}})
	if len(advice().Learning.Matches) != 0 || inspectFile(t, s, fileNamed(t, s, q, "Hotel receipt-2.txt"))[0].Corrections["category"] != "Travel" {
		t.Fatal(advice())
	}
}

func TestPreferenceFollowsOnlyCurrentExample(t *testing.T) {
	for _, op := range []string{"forget", "replace", "shallower", "forget-all"} {
		t.Run(op, func(t *testing.T) {
			s, scope, q := reviewFixture(t, map[string]string{"Hotel receipt 1.txt": "One", "Hotel receipt 2.txt": "Two"})
			a := fileNamed(t, s, q, "Hotel receipt 1.txt")
			b := fileNamed(t, s, q, "Hotel receipt 2.txt")
			change(t, s, a, FileEdit{Action: "learn"})
			change(t, s, a, FileEdit{Action: "correct", Field: "category", Value: "Travel", Preference: &Preference{Pattern: "hotel receipt", Suggestion: "Travel"}})
			switch op {
			case "forget":
				change(t, s, a, FileEdit{Action: "forget"})
			case "replace":
				if err := os.WriteFile(filepath.Join(scope.Root.Path, "Hotel receipt 1.txt"), []byte("changed"), 0600); err != nil {
					t.Fatal(err)
				}
				if len(inspectFile(t, s, b)[0].Advice.Learning.Matches) != 0 {
					t.Fatal("stale")
				}
			case "forget-all":
				if err := s.forget(t.Context(), "me"); err != nil {
					t.Fatal(err)
				}
			}
			reviewAgain(t, s, scope, "later", op != "shallower")
			if l := inspectFile(t, s, fileNamed(t, s, q, "Hotel receipt 2.txt"))[0].Advice.Learning; len(l.Matches) != 0 || op == "forget-all" && l.Enabled {
				t.Fatal(l)
			}
		})
	}
}
