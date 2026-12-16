//go:build darwin

package filesearch

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLibraryFolderShelfWithoutSearchGrants(t *testing.T) {
	f := setup(t)
	f.Librarian = func(_ context.Context, owner, id string) string {
		if owner == "local" && id == "studio" {
			return "Arthur"
		}
		return ""
	}
	f.FolderShelf = func(owner, id string) *FolderShelf {
		if owner != "local" || id != "studio" {
			t.Fatal("foreign shelf")
		}
		return &FolderShelf{Items: []FolderShortcut{{ID: "shortcut", Title: "Music Production"}, {ID: "two", Title: "Tax Records"}, {ID: "three", Title: "Video Production"}}, Review: true}
	}
	for _, action := range []string{"shelves", "search", "overview"} {
		req := LibraryRequest{Action: action, Workspace: "studio", Term: "PRODUCTION"}
		if _, err := f.Library(t.Context(), "foreign", req); err == nil {
			t.Fatal("foreign owner")
		}
		got, err := f.Library(t.Context(), "local", req)
		must(t, err)
		shelf := got.FolderShelf
		if action == "overview" {
			shelf = got.Overview.FolderShelf
		}
		want := 3
		if action == "search" {
			want = 2
		}
		if shelf == nil || len(shelf.Items) != want || shelf.Items[0].ID != "shortcut" || shelf.Items[want-1].ID != "three" || shelf.Review != (action != "search") || len(got.Folders)+len(got.Views)+len(got.Hits) != 0 {
			t.Fatal(action, got)
		}
	}
	got, err := f.Library(t.Context(), "local", LibraryRequest{Action: "search", Workspace: "studio", Term: "unrelated"})
	must(t, err)
	if got.FolderShelf != nil {
		t.Fatal("unrelated match")
	}
}

func TestLibraryOverviewProjectsOnlyCurrentApprovedFacts(t *testing.T) {
	f, req := librarySetup(t)
	ctx := t.Context()
	read := func() *LibraryOverview {
		t.Helper()
		result, err := f.Library(ctx, "local", LibraryRequest{Action: "overview", Workspace: "library"})
		must(t, err)
		body, err := json.Marshal(result)
		must(t, err)
		if result.Overview == nil || strings.Contains(string(body), "cobalt") || len(result.Folders)+len(result.Deadlines)+len(result.Hits) != 0 {
			t.Fatalf("unsafe overview: %s", body)
		}
		return result.Overview
	}
	if view := read(); !view.Filenames || view.Content || len(view.Recent) != 0 {
		t.Fatal("implicit indexing", view)
	}
	path := filepath.Join(f.docs, "trip.txt")
	must(t, os.WriteFile(path, []byte("cobalt payment due 2030-01-07"), 0o600))
	result, err := f.Library(ctx, "local", req)
	must(t, err)
	var id string
	for _, doc := range result.Folders[0].Documents {
		if doc.Path == "trip.txt" {
			id = doc.ID
		}
	}
	_, err = f.Library(ctx, "local", LibraryRequest{Action: "collect", Workspace: "library", View: &LibraryEdit{Title: "Travel", Members: []string{id}}})
	must(t, err)
	if view := read(); !view.Content || len(view.Recent) != 2 || len(view.Dates) != 1 || len(view.Collections) != 1 {
		t.Fatal(view)
	}
	f.LibraryReviewed = func(context.Context, string, string) bool { return true }
	if len(read().Dates) != 0 {
		t.Fatal("already confirmed date offered")
	}
	must(t, os.Remove(path))
	if view := read(); !view.Partial || len(view.Recent) != 1 || len(view.Collections) != 0 {
		t.Fatal("stale document in overview", view)
	}
}
