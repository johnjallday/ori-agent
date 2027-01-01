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

func TestGuideFocusRevisionUsesOnlyInspectedEvidence(t *testing.T) {
	look := Look{Rows: []Finding{{Location: Location{Path: "Hidden"}}, {Location: Location{Path: "Harbor"}}, {Location: Location{Path: "Unexamined"}}}}
	const category = "Music Production"
	var g Guide
	if _, err := g.Payload(category, look, []int{1, 2}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Advance(`{"action":"inspect","folders":[1],"text":"Check the sessions."}`); err != nil {
		t.Fatal(err)
	}
	if payload, err := g.Payload(category, look, nil, ""); err != nil || !strings.Contains(payload, "My own music") {
		t.Fatal(payload, err)
	}
	if _, err := g.Advance(`{"action":"focus","folders":[2]}`); err == nil {
		t.Fatal("asked about uninspected evidence")
	}
	q, err := g.Advance(`{"action":"focus","folders":[1],"text":"Other question?"}`)
	if err != nil || q.Text != "" || g.Focus().Choices[1] != "Client work" {
		t.Fatal(q, err)
	}
	if _, err := g.Payload(category, look, nil, "include"); err == nil {
		t.Fatal("accepted answer to another question")
	}
	if _, err := g.Payload(category, look, nil, "My own music"); err != nil {
		t.Fatal(err)
	}
	const finish = `{"action":"finish","folders":[1],"text":"One recording project.","preview":{"title":"Track songs","description":"Choose a stage for each song.","field":"Stage","choices":["Recording","Mixing"]}}`
	for _, bad := range []string{
		strings.Replace(finish, "Mixing", "recording", 1),
		strings.Replace(finish, "Mixing", "/private", 1),
		strings.Replace(finish, "Mixing", "", 1),
		strings.Replace(finish, "finish", "inspect", 1),
		strings.Replace(finish, "Stage", "Stage\",\"command\":\"Open", 1),
	} {
		if _, err := g.Advance(bad); err == nil {
			t.Fatal(bad)
		}
	}
	if step, err := g.Advance(finish); err != nil || step.Preview == nil || step.Preview.Title != "Track songs" || step.Folders[0] != 1 {
		t.Fatal(step, err)
	}
	revision, ok := g.Revision()
	if !ok {
		t.Fatal("missing revision")
	}
	if _, err := revision.Payload(category, look, []int{0}, "Client work"); err == nil {
		t.Fatal("expanded approval")
	}
	next, err := revision.Payload(category, look, nil, "Client work")
	if err != nil || strings.Contains(next, "Hidden") || strings.Contains(next, "Unexamined") || !strings.Contains(next, `"canInspect":false`) || !strings.Contains(next, `"canAsk":false`) || !strings.Contains(next, `"answer":"Client work"`) {
		t.Fatal(next, err)
	}
	for _, bad := range []string{
		`{"action":"ask","folders":[1]}`,
		`{"action":"inspect","folders":[2],"text":"Check another."}`,
	} {
		if _, err := revision.Advance(bad); err == nil {
			t.Fatal(bad)
		}
	}
}
