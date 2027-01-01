package homecategories

import (
	"strings"
	"testing"
)

func TestGuideSharesOnlyRequestedCheckedEvidence(t *testing.T) {
	look := Look{Rows: []Finding{
		{Location: Location{Path: "Private/Project", ID: "main-id"}, Reasons: []string{"Go module (go.mod)"}, Git: "directory"},
		{Location: Location{Path: "Private/Archive"}, Reasons: []string{"1 × .rs"}},
		{Location: Location{Path: "Private/Branch"}, Git: "pointer", Main: "main-id"},
		{Location: Location{Path: "Private/Hidden"}},
		{Location: Location{Path: "bad\nname"}},
	}}
	var g Guide
	first, err := g.Payload("Software", look, []int{2, 0, 1}, "")
	if err != nil || strings.Contains(first, "details") || !strings.Contains(first, "Archive") {
		t.Fatal(first, err)
	}
	step, err := g.Advance(`{"action":"inspect","folders":[1,3],"text":"Check the possible checkout and archive."}`)
	if err != nil || step.Folders[0] != 2 || step.Folders[1] != 1 {
		t.Fatal(step, err)
	}
	next, err := g.Payload("Software", look, nil, "")
	if err != nil || !strings.Contains(next, `"linkedTo":2`) || !strings.Contains(next, ".rs") || strings.Contains(next, "go.mod") {
		t.Fatal(next, err)
	}
	if _, err := g.Advance(`{"action":"ask","folders":[3],"text":"This could be an older collection."}`); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Payload("Software", look, nil, ""); err == nil {
		t.Fatal("continued without answer")
	}
	focused, err := g.Payload("Software", look, nil, "exclude")
	if err != nil || strings.Contains(focused, "Archive") || strings.Contains(focused, ".rs") || !strings.Contains(focused, `"answer":"exclude"`) {
		t.Fatal(focused, err)
	}
	for _, bad := range []string{
		`{"action":"ask","folders":[2],"text":"Again"}`,
		`{"action":"inspect","folders":[1],"text":"Repeat"}`,
		`{"action":"inspect","folders":[3],"text":"Excluded"}`,
		`{"action":"finish","folders":[2],"text":"Not inspected"}`,
		`{"action":"finish","folders":[3],"text":"Excluded"}`,
	} {
		if _, err := g.Advance(bad); err == nil {
			t.Fatal(bad)
		}
	}
	if _, err := g.Advance(`{"action":"inspect","folders":[2],"text":"Check the remaining project."}`); err != nil {
		t.Fatal(err)
	}
	last, err := g.Payload("Software", look, nil, "")
	if err != nil || !strings.Contains(last, "go.mod") || !strings.Contains(last, `"canInspect":false`) {
		t.Fatal(last, err)
	}
	step, err = g.Advance(`{"action":"finish","folders":[2],"text":"One Go project stands out."}`)
	if err != nil || step.Folders[0] != 0 {
		t.Fatal(step, err)
	}
	for _, payload := range []string{first, next, focused, last} {
		for _, secret := range []string{"Hidden", "Private", "main-id", "bad"} {
			if strings.Contains(payload, secret) {
				t.Fatal(payload)
			}
		}
	}
}

func TestGuideRejectsScopeChangesAndUnverifiedReplies(t *testing.T) {
	look := Look{Rows: []Finding{
		{Location: Location{Path: "Only"}},
		{Location: Location{Path: "bad\nname"}},
		{Location: Location{Path: "Private"}},
	}}
	for _, rows := range [][]int{nil, {-1}, {0, 0}, {1}, {3}, make([]int, GuideLimit+1)} {
		var g Guide
		if _, err := g.Payload("Music", look, rows, ""); err == nil {
			t.Fatal(rows)
		}
	}
	var g Guide
	if _, err := g.Payload("Music", look, []int{0}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Payload("Music", look, []int{2}, ""); err == nil {
		t.Fatal("expanded selection")
	}
	for _, bad := range []string{
		`{"action":"finish","folders":[],"text":"No look"}`,
		`{"action":"inspect","folders":[1,1],"text":"Twice"}`,
		`{"action":"inspect","folders":[2],"text":"Other"}`,
		`{"action":"inspect","folders":[1],"text":"Read /secret"}`,
		`{"action":"inspect","folders":[1],"text":"Check","command":"run"}`,
		`{"action":"read","folders":[1],"text":"Other"}`,
	} {
		if _, err := g.Advance(bad); err == nil {
			t.Fatal(bad)
		}
	}
}

func TestGuideBindsQuestionToAnswerChoices(t *testing.T) {
	look := Look{Rows: []Finding{{Location: Location{Path: "Client"}}, {Location: Location{Path: "Archive"}}}}
	var g Guide
	if _, err := g.Payload("Software", look, []int{0, 1}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Advance(`{"action":"inspect","folders":[1,2],"text":"Check both projects."}`); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Advance(`{"action":"compare","folders":[1]}`); err == nil {
		t.Fatal("compared a single folder")
	}
	q, err := g.Advance(`{"action":"compare","folders":[1,2],"text":"Do something else?"}`)
	if err != nil || q.Text != "" {
		t.Fatal(q, err)
	}
	if _, err := g.Payload("Software", look, nil, "include"); err == nil {
		t.Fatal("misinterpreted a comparison as inclusion")
	}
	s, err := g.Payload("Software", look, nil, "separate")
	if err != nil || !strings.Contains(s, `"answer":"separate"`) || strings.Contains(s, "linkedTo") {
		t.Fatal(s, err)
	}
}
