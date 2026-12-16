package folderagent

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestDocumentsCollectionHistoryCannotConfirmPreferenceAfterUndo(t *testing.T) {
	l, a, v := documentsFixture(t, "UAD A", "UAD B", "UAD C")
	s := l.svc
	base := t.TempDir()
	s.deps.OrganizationMemory = workspace.NewMemoryStore(preferenceFolder(func(string) (string, error) { return base, nil }))
	v, err := s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Action: "save_collection", Revision: v.Revision, Name: "Music", Folders: v.Members[:2]})
	if err != nil || v.Suggestion == nil || v.Suggestion.Name != "UAD" || len(v.Suggestion.Folders) != 3 {
		t.Fatal(v, err)
	}
	p, err := s.InterviewPreference(t.Context(), a.Owner, a.WorkspaceID, a.Agent)
	if err != nil || p.Text != "" || p.ReportRevision != v.Revision {
		t.Fatal(p, err)
	}
	v, err = s.ChooseDocuments(t.Context(), a.Owner, a.WorkspaceID, DocumentsChoice{Action: "undo_collection", Revision: v.Revision})
	if err != nil || !v.History[0].Undone || v.Group != nil {
		t.Fatal(v, err)
	}
	if s.SaveInterviewPreference(t.Context(), a.Owner, a.WorkspaceID, a.Agent, p.Revision, "Keep UAD C separate.") == nil {
		t.Fatal("stale correction authorized a preference")
	}
}

func TestDocumentsCollectionFromKeepIsExplicitAndAtomic(t *testing.T) {
	l, _, v := documentsFixture(t, "UAD A", "UAD B", "UAD C", "Other")
	s := l.svc
	choose := func(action, name string, folders ...string) {
		t.Helper()
		q := DocumentsChoice{Action: action, Name: name, Folders: folders, Revision: v.Revision}
		if _, err := s.ChooseDocuments(t.Context(), "me", "studio", q); err != nil {
			t.Fatal(action, err)
		}
		if _, err := s.ChooseDocuments(t.Context(), "me", "studio", q); err == nil {
			t.Fatal("accepted replay", action)
		}
		var err error
		v, err = s.DocumentsFirstLook("me", "studio")
		if err != nil {
			t.Fatal(err)
		}
	}
	choose("keep", "Tools", "UAD B", "UAD C")
	if v.SavedCollection() != nil {
		t.Fatal("implicit conversion")
	}
	choose("convert_group", "")
	id := v.SavedCollection().CollectionID
	if len(v.History) != 2 || v.Group.Name != "Tools" || !slices.Equal(v.Group.Folders, v.Members[1:]) {
		t.Fatal(v.Group)
	}
	choose("edit_collection", "Studio", "Other", "UAD B")
	if v.Group.CollectionID != id || v.Group.Name != "Studio" {
		t.Fatal(v.Group)
	}
	choose("remove_collection", "")
	if v.SavedCollection() != nil {
		t.Fatal("still on shelf")
	}
	for _, action := range []string{"convert_group", "save_collection", "keep", "undo"} {
		q := DocumentsChoice{Action: action, Revision: v.Revision}
		if action == "save_collection" || action == "keep" {
			q.Name, q.Folders = "Again", v.Members
		}
		if _, err := s.ChooseDocuments(t.Context(), "me", "studio", q); err == nil {
			t.Fatal(action)
		}
	}
	choose("undo_collection", "")
	if v.SavedCollection().CollectionID != id || v.Group.Name != "Studio" {
		t.Fatal(v.Group)
	}
	choose("undo_collection", "")
	if v.Group.Name != "Tools" || !v.History[2].Undone {
		t.Fatal(v.Group)
	}
	choose("undo_collection", "")
	if v.SavedCollection() != nil || v.Group.Action != "keep" {
		t.Fatal(v.Group)
	}
	choose("undo", "")
	choose("dismiss", "")
	for _, q := range []DocumentsChoice{{Action: "convert_group"}, {Action: "save_collection", Name: "Again", Folders: v.Folders}} {
		q.Revision = v.Revision
		if _, err := s.ChooseDocuments(t.Context(), "me", "studio", q); err == nil {
			t.Fatal("revived suggestion")
		}
	}
	if l.memory.calls.Load() != 0 || l.pins.calls.Load() != 1 {
		t.Fatal("unexpected side effects")
	}
}

func TestDocumentsCollectionConcurrentSavesHaveOneWinner(t *testing.T) {
	l, _, v := documentsFixture(t, "UAD A", "UAD B", "UAD C")
	q := DocumentsChoice{Action: "save_collection", Name: "Studio", Folders: v.Members, Revision: v.Revision}
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := l.svc.ChooseDocuments(t.Context(), "me", "studio", q)
			results <- err
		}()
	}
	first, second := <-results, <-results
	if (first == nil) == (second == nil) {
		t.Fatal(first, second)
	}
	saved, err := l.svc.DocumentsFirstLook("me", "studio")
	if err != nil || saved.SavedCollection() == nil || len(saved.History) != 1 {
		t.Fatal(saved.History, err)
	}
}

func TestDocumentsCollectionUsesOnlyOriginalTopLevelFolders(t *testing.T) {
	l, a, v := documentsFixture(t, "UAD A", "UAD B", "UAD C", "Other")
	s := l.svc
	q := DocumentsChoice{Action: "save_collection", Name: "Tools", Revision: v.Revision}
	for _, bad := range [][]string{{"Other"}, {"Other", "Other"}, {"UAD A", "Other/child"}, {"Unknown", "UAD A"}} {
		q.Folders = bad
		if _, err := s.ChooseDocuments(t.Context(), "me", "studio", q); err == nil {
			t.Fatal(bad)
		}
	}
	q.Folders = []string{"UAD A", "UAD C", "Other"}
	saved, err := s.ChooseDocuments(t.Context(), "me", "studio", q)
	if err != nil || saved.SavedCollection() == nil {
		t.Fatal(err)
	}
	id := saved.Group.CollectionID
	location, err := s.LocateCollectionFolder("me", "studio", saved.Revision, "Other")
	if err != nil || location.Link != a.Reference || location.Stamp == "" {
		t.Fatal(location, err)
	}
	for _, name := range []string{"UAD B", "../Other", "Other/child"} {
		if _, err := s.LocateCollectionFolder("me", "studio", saved.Revision, name); err == nil {
			t.Fatal(name)
		}
	}
	if _, err := s.LocateCollectionFolder("me", "studio", v.Revision, "Other"); err == nil {
		t.Fatal("stale revision")
	}
	path := filepath.Join(a.Root, "Other")
	if err := os.Rename(path, path+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o750); err != nil {
		t.Fatal(err)
	}
	if _, err := s.LocateCollectionFolder("me", "studio", saved.Revision, "Other"); err == nil {
		t.Fatal("same-name replacement")
	}
	got, err := s.CollectionReview("me", "studio", id)
	if err != nil || !slices.Equal(got.Unavailable, []string{"Other"}) {
		t.Fatal(err, got.Unavailable)
	}
	if _, err := s.CollectionReview("me", "studio", "unknown"); err == nil {
		t.Fatal("wrong collection")
	}
	q.Action, q.Name, q.Revision = "edit_collection", "Renamed", saved.Revision
	if _, err := s.ChooseDocuments(t.Context(), "me", "studio", q); err == nil {
		t.Fatal("accepted replacement")
	}
	q.Folders = q.Folders[:2]
	edited, err := s.ChooseDocuments(t.Context(), "me", "studio", q)
	if err != nil {
		t.Fatal(err)
	}
	undo, err := s.ChooseDocuments(t.Context(), "me", "studio", DocumentsChoice{Action: "undo_collection", Revision: edited.Revision})
	if err != nil || !slices.Equal(undo.Unavailable, []string{"Other"}) {
		t.Fatal("undo treated a replacement as available", err)
	}
	a.Binding = "changed"
	if _, err := s.CollectionReview("me", "studio", id); err == nil {
		t.Fatal("changed connection")
	}
}
