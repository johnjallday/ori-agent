package workspace

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestInboxLeadOnlySeesApprovedMetadataAndCannotChooseTrash(t *testing.T) {
	requireMacMove(t)
	f, docs, _ := mailroomFixture(t)
	f.link(t, "private", "Not approved", t.TempDir())
	var dest []inboxDestination
	scope := []string{"documents", "project"}
	f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
	items := f.inboxChoices(t)[:3]
	calls := 0
	f.h.SetFolderSuggester(func(_ context.Context, workspace, lead string, input FolderSuggestionInput) (FolderSuggestionAnswer, error) {
		calls++
		data, _ := json.Marshal(input)
		for _, forbidden := range []string{"Not approved", "Song.als", docs, "selection", ".Trash", "trash", "decision", "modified", "size", "comparison"} {
			if strings.Contains(string(data), forbidden) {
				t.Fatalf("unexpected metadata %s", data)
			}
		}
		if workspace != f.id || lead != "Avery" || len(input.Files) != 3 || input.Files[0].Name != "Notes.txt" || input.Files[0].Type != ".txt" || !slices.Contains(input.Folders, "Documents/Music/Demos") || !slices.Contains(input.Folders, "Downloads/Albums") {
			t.Fatalf("wrong scope %s", data)
		}
		return FolderSuggestionAnswer{Choices: map[string]string{"Notes.txt": "Documents/Music/Demos", "Alternate.RPP": "Trash", "Song.rpp": "Downloads/Albums"}}, nil
	})
	req := inboxRequest{Action: "suggest", Scope: scope, Approved: dest, Items: items}
	var answer struct {
		Suggestions []inboxSuggestion `json:"suggestions"`
	}
	f.inbox(t, req, &answer)
	s := answer.Suggestions
	if len(s) != 3 || s[0].Destination.Folder != "Music/Demos" || s[1].Destination != nil || s[2].Destination.Folder != "Albums" {
		t.Fatalf("bad answer %+v", s)
	}
	if err := os.Mkdir(filepath.Join(docs, "Late arrival"), 0750); err != nil {
		t.Fatal(err)
	}
	out, _ := proposalCall(t, f, f.h.DownloadBatch, "", req)
	if out.Code != 409 || calls != 1 {
		t.Fatal("sent an unapproved name")
	}
}
func TestInboxNewFolderRequiresTickAndUndoUsesEveryLink(t *testing.T) {
	requireMacMove(t)
	f, docs, _ := mailroomFixture(t)
	var dest []inboxDestination
	scope := []string{"documents", "project"}
	f.inbox(t, inboxRequest{Action: "destinations", Scope: scope}, &dest)
	items := f.inboxChoices(t)[:3]
	f.h.SetFolderSuggester(func(context.Context, string, string, FolderSuggestionInput) (FolderSuggestionAnswer, error) {
		return FolderSuggestionAnswer{Choices: map[string]string{"Notes.txt": "Documents/Trip", "Alternate.RPP": "Documents/Trip", "Song.rpp": "Downloads/Albums"}}, nil
	})
	var a struct {
		Suggestions []inboxSuggestion `json:"suggestions"`
	}
	f.inbox(t, inboxRequest{Action: "suggest", Scope: scope, Approved: dest, Items: items}, &a)
	for i, s := range a.Suggestions {
		d := s.Destination
		items[i] = inboxChoice{linkedMoveBodyItem: items[i].linkedMoveBodyItem, Decision: "move", Into: d.Into, Destination: d.Selection, Folder: d.Folder, NewFolder: s.NewFolder}
	}
	out, _ := proposalCall(t, f, f.h.DownloadBatch, "", inboxRequest{Action: "preview", ID: "8be19687-b413-4ab0-8bbc-d0033cae604e", Items: items})
	if out.Code != 409 {
		t.Fatal("accepted without tick")
	}
	items[0].Create = true
	items[1].Create = true
	req := f.inboxPreview(t, items...)
	var r inboxReceipt
	f.inbox(t, req, &r)
	for _, o := range r.Outcomes {
		if o.Result != "moved" {
			t.Fatalf("not moved %+v", r)
		}
	}
	f.inbox(t, inboxRequest{Action: "undo", ID: r.ID}, &r)
	if exists(t, filepath.Join(docs, "Trip")) {
		t.Fatal("new folder not removed")
	}
	for _, o := range r.Outcomes {
		if o.Undo != "back" || !exists(t, filepath.Join(f.root, o.Name)) {
			t.Fatalf("not restored %+v", r)
		}
	}
}
