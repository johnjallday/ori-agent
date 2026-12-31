package sessionhttp

import (
	"path/filepath"
	"reflect"
	"testing"
)

func TestHomeCategoriesOnlyGroupsSelectedLocations(t *testing.T) {
	h, _ := scanFixture(t, "Documents/Tax Returns/2026.pdf", "Documents/Demos/track.wav", "Documents/Records/go.mod", "Desktop/Releases/", "Desktop/Live/show.rpp", "Downloads/Private/salary.pdf")
	for _, keys := range [][]string{nil, {"documents", "documents"}, {"../Desktop"}, {"/tmp"}} {
		if _, err := h.ScanCategories(t.Context(), "owner", keys); err == nil {
			t.Fatalf("accepted %v", keys)
		}
	}
	got, err := h.ScanCategories(t.Context(), "owner", []string{"documents", "desktop"})
	if err != nil {
		t.Fatal(err)
	}
	rows := map[string]string{}
	for _, f := range got.Folders {
		if f.ID == "" {
			t.Fatal("missing folder identity")
		}
		rows[filepath.Base(f.Path)] = f.Category
	}
	want := map[string]string{"Tax Returns": "Tax", "Demos": "Music", "Records": "Software", "Releases": "", "Live": "Music"}
	if len(got.Warnings) != 0 || !reflect.DeepEqual(rows, want) || len(got.Folders) != len(want) {
		t.Fatalf("%+v", got)
	}
}

func TestHomeCategoriesEmptyAndUnavailableAreDifferent(t *testing.T) {
	h, _ := scanFixture(t)
	empty, err := h.ScanCategories(t.Context(), "owner", []string{"documents"})
	if err != nil || len(empty.Folders) != 0 || len(empty.Warnings) != 0 {
		t.Fatalf("%+v %v", empty, err)
	}
	// The fixture resolves Music to home itself. Never list this unsafe root.
	missing, err := h.ScanCategories(t.Context(), "owner", []string{"music"})
	if err != nil || len(missing.Folders) != 0 || len(missing.Warnings) == 0 {
		t.Fatalf("%+v %v", missing, err)
	}
}
