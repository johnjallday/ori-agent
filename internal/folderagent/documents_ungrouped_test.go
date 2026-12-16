package folderagent

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func TestDocumentsUngroupedOverlapAndExplicitCreation(t *testing.T) {
	l, a, v := discoveryFixture(t)
	choose := func(q DocumentsChoice) {
		t.Helper()
		q.Revision = v.Revision
		var err error
		v, err = l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q)
		if err != nil {
			t.Fatal(q, err)
		}
		if _, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q); err == nil {
			t.Fatal("accepted a stale choice")
		}
	}
	travel, records := v.Suggestions[0], v.Suggestions[1]
	choose(DocumentsChoice{Action: "dismiss", SuggestionID: travel.ID})
	statuses := map[string]string{"Flights": "separate", "Hotels": "pending", "Invoices": "pending", "Spare": "unmatched"}
	if !maps.Equal(v.UngroupedStatus, statuses) || v.FoldersReviewed != 2 {
		t.Fatal(v.UngroupedStatus, v.FoldersReviewed)
	}
	choose(DocumentsChoice{Action: "create_collection", Name: "My trips", Folders: travel.Folders})
	created := v.Suggestion.ID
	if !v.Suggestion.Manual || created == travel.ID || v.SavedCollection() == nil || v.Suggestions[0].Group.Action != "dismiss" || v.Pending != 1 {
		t.Fatal(v.Suggestions)
	}
	id := v.SavedCollection().CollectionID
	choose(DocumentsChoice{Action: "edit_collection", SuggestionID: created, Name: "My trips", Folders: []string{"Flights", "Hotels", "Spare"}})
	if !slices.Equal(v.Ungrouped, []string{"Invoices"}) || v.SavedCollection().CollectionID != id || v.FoldersReviewed != 3 {
		t.Fatal(v.Ungrouped, v.Group)
	}
	choose(DocumentsChoice{Action: "undo_collection", SuggestionID: created})
	choose(DocumentsChoice{Action: "undo_collection", SuggestionID: created})
	if !maps.Equal(v.UngroupedStatus, statuses) || len(v.Suggestions) != 2 || v.Pending != 1 || v.Suggestions[0].Group.Action != "dismiss" {
		t.Fatal(v.UngroupedStatus, v.Suggestions)
	}
	choose(DocumentsChoice{Action: "create_collection", Name: "Receipts", Folders: []string{"Invoices", "Hotels"}})
	if v.Suggestion.ID != records.ID || v.Pending != 0 || v.Group.Name != "Receipts" || len(v.Suggestions) != 2 {
		t.Fatal(v.Suggestions)
	}
	choose(DocumentsChoice{Action: "remove_collection", SuggestionID: records.ID})
	if len(v.Ungrouped) != 4 || v.UngroupedStatus["Hotels"] != "separate" || v.FoldersReviewed != 3 {
		t.Fatal(v.UngroupedStatus, v.FoldersReviewed)
	}
}

func TestDocumentsUngroupedReviewUsesOnlyConfirmedSelection(t *testing.T) {
	l, a, v := documentsFixture(t, "Flights", "Hotels", "Invoices", "Spare", "Other")
	if len(v.Suggestions) != 0 || v.UngroupedStatus["Other"] != "unchecked" {
		t.Fatal(v)
	}
	s := l.svc
	var err error
	v, err = s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Action: "create_collection", Revision: v.Revision, Name: "Personal", Folders: []string{"Other", "Spare"}})
	if err != nil || v.SavedCollection() == nil || v.NamesChecked != 0 {
		t.Fatal(v, err)
	}
	id := v.Group.CollectionID
	calls := 0
	q := DocumentsChoice{Action: "review_selected", Revision: v.Revision, Folders: []string{"Hotels", "Flights"}}
	s.deps.AskDocumentsNames = func(_ context.Context, _, _, _, payload string) (*llm.ChatResponse, error) {
		calls++
		var in documentsNamesInput
		if json.Unmarshal([]byte(payload), &in) != nil || !in.Partial || !slices.Equal(in.Folders, q.Folders) || len(in.Files) != 0 {
			t.Fatal(payload)
		}
		if _, err := s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Action: "review_names", Revision: q.Revision}); err == nil {
			t.Fatal("concurrent batch")
		}
		return &llm.ChatResponse{FinishReason: "stop", Content: `{"observation":"Flights and Hotels.","question":"Which trip?","next":[1],"groups":[{"name":"Trips","folders":[1,2],"reason":"Flights are related to Hotels."}]}`}, nil
	}
	if _, err = s.CollectionReview(a.Owner, a.WorkspaceID, ""); err != nil || calls != 0 {
		t.Fatal("opening made a request", err)
	}
	for _, action := range []string{"create_collection", "review_selected"} {
		for _, bad := range [][]string{nil, {"Hotels"}, {"Hotels", "Hotels"}, {"Hotels", "Other"}, {"Invoices", "Hotels/child"}, {"Flights", "Unknown"}} {
			choice := DocumentsChoice{Action: action, Revision: v.Revision, Folders: bad}
			if action == "create_collection" {
				choice.Name = "Invalid"
			}
			if _, err = s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, choice); err == nil || calls != 0 {
				t.Fatal(choice, calls)
			}
		}
	}
	v, err = s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q)
	if err != nil || calls != 1 || v.NamesChecked != 2 || v.Pending != 1 || v.UngroupedStatus["Invoices"] != "unchecked" || len(v.Suggestions) != 2 {
		t.Fatal(v, calls, err)
	}
	if _, err = s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q); err == nil || calls != 1 {
		t.Fatal("stale selection sent")
	}
	v, err = s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Action: "dismiss", Revision: v.Revision, SuggestionID: v.Suggestion.ID})
	if err != nil {
		t.Fatal(err)
	}
	q.Revision = v.Revision
	v, err = s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q)
	if err != nil || calls != 2 || v.Pending != 0 || v.NamesChecked != 2 || v.UngroupedStatus["Flights"] != "separate" || len(v.Suggestions) != 2 {
		t.Fatal(v, calls, err)
	}
	reopened, err := s.CollectionReview(a.Owner, a.WorkspaceID, id)
	if err != nil || reopened.Group.Name != "Personal" || !reopened.Suggestion.Manual || l.memory.calls.Load() != 0 {
		t.Fatal(reopened, err)
	}
}

func TestDocumentsUngroupedReviewRejectsOverflowAndReplacement(t *testing.T) {
	v := DocumentsSummary{UngroupedStatus: map[string]string{}}
	var short, long []string
	for i := range 97 {
		name := fmt.Sprintf("Name%d", i)
		wide := name + strings.Repeat("文", 60)
		v.UngroupedStatus[name], v.UngroupedStatus[wide] = "unchecked", "unchecked"
		short, long = append(short, name), append(long, wide)
	}
	if _, ok := v.selectedBatch(short[:96]); !ok {
		t.Fatal("rejected exact count limit")
	}
	for _, selection := range [][]string{short, long[:80]} {
		if _, ok := v.selectedBatch(selection); ok {
			t.Fatal("silently clipped a selection")
		}
	}
	l, a, v := documentsFixture(t, "Flights", "Hotels", "Spare")
	q := DocumentsChoice{Action: "review_selected", Revision: v.Revision, Folders: []string{"Flights", "Hotels"}}
	failed, err := l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q)
	if err != nil || failed.ReviewProblem == "" || failed.Revision != v.Revision || failed.NamesChecked != 0 {
		t.Fatal(failed, err)
	}
	calls := 0
	l.svc.deps.AskDocumentsNames = func(context.Context, string, string, string, string) (*llm.ChatResponse, error) {
		calls++
		path := filepath.Join(a.Root, "Flights")
		if err := os.Rename(path, path+"-old"); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(path, 0o750); err != nil {
			t.Fatal(err)
		}
		return &llm.ChatResponse{FinishReason: "stop", Content: travelReply}, nil
	}
	for range 2 {
		if _, err = l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q); err == nil || calls != 1 {
			t.Fatal("accepted replacement or sent replaced name")
		}
	}
	q.Action, q.Name = "create_collection", "Travel"
	if _, err = l.svc.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, q); err == nil {
		t.Fatal("linked a replacement")
	}
}
