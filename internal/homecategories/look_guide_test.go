package homecategories

import (
	"fmt"
	"strings"
	"testing"
)

func TestGuideFiltersDirectoryWithoutLosingLateProjects(t *testing.T) {
	look := Look{Rows: []Finding{
		{Location: Location{Path: "Private/Studio", ID: "root-id"}},
		{Location: Location{Path: "Private/Studio/bad\nname"}},
		{Location: Location{Path: "Private/Studio/Unsafe"}, Reasons: []string{"bad/clue"}},
	}}
	for len(look.Rows) < maxLookFolders-1 {
		look.Rows = append(look.Rows, Finding{Location: Location{Path: fmt.Sprintf("Private/Studio/Other%d", len(look.Rows))}})
	}
	look.Rows = append(look.Rows, Finding{Location: Location{Path: "Private/Studio/Album-1"}, Files: 1, Reasons: []string{"REAPER session (*.rpp)", "1 × .rpp"}})
	var g Guide
	first, err := g.Payload("Music Production", look, "")
	if err != nil || !strings.Contains(first, `"name":"Album-1","parent":1`) || !strings.Contains(first, "REAPER session") || !strings.Contains(first, "Some of them") {
		t.Fatal("missing project, parent, or question", err)
	}
	for _, secret := range []string{"Private", "root-id", "bad", "Unsafe"} {
		if strings.Contains(first, secret) {
			t.Fatal("unexpected evidence", secret)
		}
	}
	step, err := g.Advance(fmt.Sprintf(`{"action":"finish","folders":[%d],"text":"A recording session."}`, maxLookFolders-2))
	if err != nil || step.Folders[0] != maxLookFolders-1 {
		t.Fatal(step, err)
	}
	look.Rows = append(look.Rows, Finding{Location: Location{Path: "Extra"}})
	if _, err := new(Guide).Payload("Music", look, ""); err == nil {
		t.Fatal("accepted an oversized snapshot")
	}
}

func TestGuideHidesExcludedNamesAndRelationships(t *testing.T) {
	look := Look{Rows: []Finding{
		{Location: Location{Path: "Private/Project", ID: "main-id"}, Reasons: []string{"Go module (go.mod)"}, Git: "directory"},
		{Location: Location{Path: "Private/Project/Archive"}, Reasons: []string{"1 × .rs"}},
		{Location: Location{Path: "Private/Branch"}, Git: "pointer", Main: "main-id"},
	}}
	var g Guide
	first, err := g.Payload("Software", look, "")
	if err != nil || !strings.Contains(first, `"linkedTo":1`) || !strings.Contains(first, `"parent":1`) || !strings.Contains(first, "go.mod") {
		t.Fatal(first, err)
	}
	if _, err := g.Advance(`{"action":"ask","folders":[1],"text":"Other question?"}`); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Payload("Software", look, ""); err == nil {
		t.Fatal("continued without answer")
	}
	focused, err := g.Payload("Software", look, "exclude")
	if err != nil || !strings.Contains(focused, `"answer":"exclude"`) || !strings.Contains(focused, `"number":2`) {
		t.Fatal(focused, err)
	}
	for _, secret := range []string{"Project", "go.mod", "linkedTo", "parent", "main-id", "Private"} {
		if strings.Contains(focused, secret) {
			t.Fatal(focused)
		}
	}
	for _, bad := range []string{
		`{"action":"ask","folders":[2],"text":"Again"}`,
		`{"action":"inspect","folders":[2],"text":"Repeat"}`,
		`{"action":"finish","folders":[1],"text":"Excluded"}`,
	} {
		if _, err := g.Advance(bad); err == nil {
			t.Fatal(bad)
		}
	}
	if _, err := g.Advance(`{"action":"finish","folders":[2],"text":"One source file."}`); err != nil {
		t.Fatal(err)
	}
	if _, ok := g.Revision(); ok {
		t.Fatal("revived an excluded folder")
	}
}

func TestGuideRejectsScopeChangesAndUnverifiedReplies(t *testing.T) {
	look := Look{Rows: []Finding{
		{Location: Location{Path: "Only"}},
		{Location: Location{Path: "bad\nname"}},
	}}
	var g Guide
	if _, err := g.Payload("Music", Look{}, ""); err == nil {
		t.Fatal("accepted empty look")
	}
	if _, err := g.Payload("Music", look, ""); err != nil {
		t.Fatal(err)
	}
	look.Rows[1].Path = "Other"
	if _, err := g.Payload("Music", look, ""); err == nil {
		t.Fatal("expanded selection")
	}
	for _, bad := range []string{
		`{"action":"finish","folders":[1,1],"text":"Twice"}`,
		`{"action":"finish","folders":[2],"text":"Other"}`,
		`{"action":"finish","folders":[1],"text":"Read /secret"}`,
		`{"action":"finish","folders":[1],"text":"Check","command":"run"}`,
		`{"action":"read","folders":[1],"text":"Other"}`,
		`{"action":"inspect","folders":[1],"text":"Other"}`,
	} {
		if _, err := g.Advance(bad); err == nil {
			t.Fatal(bad)
		}
	}
	if _, err := g.Advance(`{"action":"finish","folders":[],"text":"No clear matches."}`); err != nil {
		t.Fatal(err)
	}
}

func TestGuideBindsQuestionToAnswerChoices(t *testing.T) {
	look := Look{Rows: []Finding{{Location: Location{Path: "Client"}}, {Location: Location{Path: "Archive"}}}}
	var g Guide
	if _, err := g.Payload("Software", look, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := g.Advance(`{"action":"compare","folders":[1]}`); err == nil {
		t.Fatal("compared a single folder")
	}
	q, err := g.Advance(`{"action":"compare","folders":[1,2],"text":"Do something else?"}`)
	if err != nil || q.Text != "" {
		t.Fatal(q, err)
	}
	if _, err := g.Payload("Software", look, "include"); err == nil {
		t.Fatal("misinterpreted a comparison as inclusion")
	}
	s, err := g.Payload("Software", look, "separate")
	if err != nil || !strings.Contains(s, `"answer":"separate"`) || strings.Contains(s, "linkedTo") {
		t.Fatal(s, err)
	}
}

func TestGuideFocusRevisionUsesOnlyEligibleEvidence(t *testing.T) {
	look := Look{Rows: []Finding{{Location: Location{Path: "Hidden\n"}}, {Location: Location{Path: "Harbor"}}, {Location: Location{Path: "Unexamined\n"}}}}
	const category = "Music"
	var g Guide
	if payload, err := g.Payload(category, look, ""); err != nil || !strings.Contains(payload, "My own music") {
		t.Fatal(payload, err)
	}
	if _, err := g.Advance(`{"action":"focus","folders":[2]}`); err == nil {
		t.Fatal("asked about ineligible evidence")
	}
	q, err := g.Advance(`{"action":"focus","folders":[1],"text":"Other question?"}`)
	if err != nil || q.Text != "" || g.Focus().Choices[0] != "Listening" || g.Focus().Choices[2] != "Client work" {
		t.Fatal(q, err)
	}
	if _, err := g.Payload(category, look, "include"); err == nil {
		t.Fatal("accepted answer to another question")
	}
	if _, err := g.Payload(category, look, "My own music"); err != nil {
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
	if _, err := revision.Payload(category, Look{Rows: look.Rows[1:]}, "Client work"); err == nil {
		t.Fatal("expanded approval")
	}
	next, err := revision.Payload(category, look, "Client work")
	if err != nil || strings.Contains(next, "Hidden") || strings.Contains(next, "Unexamined") || !strings.Contains(next, `"canAsk":false`) || !strings.Contains(next, `"answer":"Client work"`) {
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
