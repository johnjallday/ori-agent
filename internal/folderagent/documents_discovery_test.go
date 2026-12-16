package folderagent

import (
	"context"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

const discoveryReply = `{"observation":"Flights and Hotels may be useful together.","question":"Do you search by trip?","next":[1],"groups":[{"name":"Travel","folders":[2,1],"reason":"Flights and Hotels are bookings."},{"name":"Records","folders":[2,3],"reason":"Hotels and Invoices may be expenses."},{"name":"Trips","folders":[1,2],"reason":"Flights and Hotels go together."}]}`

func discoveryFixture(t *testing.T) (*linkedHarness, *EverydayLook, DocumentsSummary) {
	t.Helper()
	return documentsFixtureWith(t, func(s *Service, _ *EverydayLook) {
		s.deps.AskDocumentsNames = func(context.Context, string, string, string, string) (*llm.ChatResponse, error) {
			return &llm.ChatResponse{Content: discoveryReply, FinishReason: "stop"}, nil
		}
	}, "Flights", "Hotels", "Invoices", "Spare")
}

func TestDocumentsDiscoveryUsesOriginalSetsNotModelLabels(t *testing.T) {
	l, _, v := discoveryFixture(t)
	if len(v.Suggestions) != 2 || v.Suggestions[0].ID == "" || v.Suggestions[1].ID == v.Suggestions[0].ID || v.Suggestions[1].Name != "Records" {
		t.Fatal(v.Suggestions)
	}
	r, err := l.svc.deps.Store.Read("studio")
	if err != nil {
		t.Fatal(err)
	}
	groups := r.DocumentsLook.Advice.Groups
	groups[0].Name = "Different"
	groups[0].Folders = []string{"Hotels", "Flights"}
	groups[0], groups[1] = groups[1], groups[0]
	if r.documentsSummary().Suggestions[1].ID != v.Suggestions[0].ID {
		t.Fatal("identity changed with model ordering")
	}
	for i := range r.Map.Folders {
		if r.Map.Folders[i].Path == "Flights" {
			r.Map.Folders[i].BranchWitness = "replacement"
		}
	}
	if r.documentsSummary().Suggestions[1].ID == v.Suggestions[0].ID {
		t.Fatal("identity followed a replacement")
	}
	in := documentsNamesInput{Folders: v.Folders}
	for _, bad := range []string{"[2,2]", "[1,5]", "[1]"} {
		if in.parse(strings.Replace(discoveryReply, "[2,3]", bad, 1)) != nil {
			t.Fatal(bad)
		}
	}
	if in.parse(strings.Replace(discoveryReply, "Hotels and Invoices may be expenses.", "Flights are nice.", 1)) != nil {
		t.Fatal("reason unrelated to members")
	}
}

func TestDocumentsDiscoveryTargetsOneOriginalSet(t *testing.T) {
	l, a, v := discoveryFixture(t)
	first, second := v.Suggestions[0], v.Suggestions[1]
	choose := func(q DocumentsChoice, ok bool) {
		t.Helper()
		if q.Revision == "" {
			q.Revision = v.Revision
		}
		next, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q)
		if (err == nil) != ok {
			t.Fatal(q, err)
		}
		if ok {
			v = next
		}
	}
	save := DocumentsChoice{Action: "save_collection", Name: "Bookings", Folders: first.Folders, Revision: v.Revision}
	choose(save, false)
	save.SuggestionID = "wrong"
	choose(save, false)
	save.SuggestionID = first.ID
	choose(save, true)
	id := v.Group.CollectionID
	save.SuggestionID = second.ID
	choose(save, false)
	choose(DocumentsChoice{Action: "dismiss", SuggestionID: second.ID}, true)
	if v.Suggestions[0].Group.CollectionID != id || v.Group.Action != "dismiss" {
		t.Fatal(v.Suggestions)
	}
	choose(DocumentsChoice{Action: "undo", SuggestionID: second.ID}, true)
	choose(DocumentsChoice{Action: "save_collection", SuggestionID: second.ID, Name: "Bookings", Folders: second.Folders}, true)
	if v.Group.CollectionID == id {
		t.Fatal("shared collection ID")
	}
	choose(DocumentsChoice{Action: "edit_collection", SuggestionID: first.ID, Name: "Travel", Folders: []string{"Hotels", "Spare"}}, true)
	choose(DocumentsChoice{Action: "undo_collection", SuggestionID: first.ID}, true)
	if v.Group.Name != "Bookings" || v.Group.CollectionID != id || !v.History[1].Undone || len(v.Suggestions[1].History) != 2 || v.Suggestions[1].Group.Name != "Bookings" {
		t.Fatal(v.Suggestions)
	}
	if _, err := l.svc.LocateSuggestionFolder(a.Owner, a.WorkspaceID, v.Revision, second.ID, "Flights"); err == nil {
		t.Fatal("crossed collections")
	}
	if got, err := l.svc.CollectionReview(a.Owner, a.WorkspaceID, v.Suggestions[1].Group.CollectionID); err != nil || got.Suggestion.ID != second.ID {
		t.Fatal(err, got.Suggestion)
	}
}

func TestDocumentsDiscoveryProgressSurvivesRollover(t *testing.T) {
	l, a, v := discoveryFixture(t)
	first, second := v.Suggestions[0], v.Suggestions[1]
	choose := func(id, action string, folders ...string) {
		t.Helper()
		q := DocumentsChoice{Revision: v.Revision, SuggestionID: id, Action: action, Folders: folders}
		if folders != nil {
			q.Name = "Records"
		}
		var err error
		v, err = l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q)
		if err != nil {
			t.Fatal(err)
		}
	}
	if v.NamesChecked != 4 || v.NamesListed != 4 || v.FoldersReviewed != 0 || len(v.Ungrouped) != 4 {
		t.Fatal(v)
	}
	choose(first.ID, "dismiss")
	resume, err := l.svc.DocumentsFirstLook(a.Owner, a.WorkspaceID)
	if err != nil || resume.Pending != 1 || resume.Suggestion.ID != second.ID || resume.FoldersReviewed != 2 || len(resume.Ungrouped) != 4 {
		t.Fatal(resume, err)
	}
	choose(second.ID, "save_collection", "Hotels", "Spare")
	if v.FoldersReviewed != 4 || strings.Join(v.Ungrouped, ",") != "Flights,Invoices" {
		t.Fatal(v)
	}
	for range 23 {
		choose(second.ID, "edit_collection", "Hotels", "Invoices")
		if v.FoldersReviewed != 3 || strings.Join(v.Ungrouped, ",") != "Flights,Spare" {
			t.Fatal(v)
		}
		choose(second.ID, "undo_collection")
	}
	if len(v.History) != 20 || v.Group == nil || v.Suggestions[0].Group.Action != "dismiss" || v.Pending != 0 {
		t.Fatal(v)
	}
	choose(first.ID, "undo")
	if v.Pending != 1 || v.FoldersReviewed != 3 || len(v.Ungrouped) != 2 {
		t.Fatal(v)
	}
	choose(second.ID, "undo_collection")
	if v.Pending != 2 || v.FoldersReviewed != 0 || len(v.Ungrouped) != 4 {
		t.Fatal(v)
	}
}

func TestDocumentsLegacyHistoryRemainsBoundToOriginalFamily(t *testing.T) {
	for _, action := range []string{"dismiss", "keep", "save_collection"} {
		t.Run(action, func(t *testing.T) {
			l, a, _ := documentsFixture(t, "Tax A", "Tax B", "Tax C", "Trip A", "Trip B", "Trip C", "Trip D")
			previous := FolderDecision{Action: action}
			if action != "dismiss" {
				previous.Name = "Bookings"
				previous.Folders = []string{"Trip B", "Trip C"}
			}
			if action == "save_collection" {
				previous.CollectionID = "existing"
			}
			_, err := l.svc.deps.Store.Update(a.WorkspaceID, func(r *Record) error {
				r.DocumentsLook.Advice = nil
				r.DocumentsLook.Decisions = []FolderDecision{previous}
				return nil
			})
			if err != nil {
				t.Fatal(err)
			}
			v, err := l.svc.DocumentsFirstLook(a.Owner, a.WorkspaceID)
			if err != nil || v.Pending != 1 || v.Suggestion.Name != "Tax" || v.Suggestions[0].Name != "Trip" {
				t.Fatal(err, v.Suggestions)
			}
			after, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Revision: v.Revision, Action: "dismiss", SuggestionID: v.Suggestion.ID})
			if err != nil || after.Pending != 0 {
				t.Fatal(after, err)
			}
			prior := after.Suggestions[0].Group
			if prior.Action != action || prior.CollectionID != previous.CollectionID || prior.Name != previous.Name {
				t.Fatal(prior)
			}
			if action == "keep" {
				converted, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Revision: after.Revision, Action: "convert_group", SuggestionID: after.Suggestions[0].ID})
				if err != nil || converted.SavedCollection() == nil || strings.Join(converted.Group.Folders, ",") != "Trip B,Trip C" || converted.Suggestions[1].Group.Action != "dismiss" {
					t.Fatal(converted, err)
				}
			}
		})
	}
}

func TestDocumentsLegacyModelReportKeepsSingleSuggestion(t *testing.T) {
	l, a, _ := discoveryFixture(t)
	_, err := l.svc.deps.Store.Update(a.WorkspaceID, func(r *Record) error {
		r.DocumentsLook.Advice = &DocumentsAdvice{Observation: "Flights and Hotels", GroupName: "Travel", Members: []string{"Flights", "Hotels"}}
		r.DocumentsLook.Decisions = []FolderDecision{{Action: "dismiss"}}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	v, err := l.svc.DocumentsFirstLook(a.Owner, a.WorkspaceID)
	if err != nil || v.NamesChecked != 4 || v.Pending != 0 || v.CanAsk || v.Group.Action != "dismiss" {
		t.Fatal(v, err)
	}
	v, err = l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Revision: v.Revision, Action: "undo"})
	if err != nil || v.Pending != 1 || v.GroupName != "Travel" || v.FoldersReviewed != 0 {
		t.Fatal(v, err)
	}
}

func TestDocumentsDiscoveryLocalFamilies(t *testing.T) {
	_, _, v := documentsFixture(t, "Tax A", "Tax B", "Tax C", "Trip A", "Trip B", "Trip C", "Trip D", "Other")
	if len(v.Suggestions) != 2 || v.Prefix != "Trip" || !v.Suggestions[1].Local || !strings.HasPrefix(v.Basis, "Local summary") {
		t.Fatal(v.Suggestions, v.Basis)
	}
}
