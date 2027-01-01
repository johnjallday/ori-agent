package sessionhttp

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestHomeCategoriesOnlyGroupsSelectedLocations(t *testing.T) {
	h, _ := scanFixture(t, "Documents/Tax Returns/2026.pdf", "Documents/Demos/track.wav", "Documents/Records/go.mod", "Desktop/Releases/", "Desktop/Live/show.rpp", "Downloads/Private/salary.pdf",
		"Documents/__pycache__/a.pyc", "Desktop/__MACOSX/extra/", "Desktop/Releases/__pycache__/ignored.py")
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

func TestHomeCategoriesChooseOnlyVisibleHomeChildren(t *testing.T) {
	h, home := scanFixture(t, "Projects/Studio/take.wav", "Tax Returns/form.pdf", "Elsewhere/Private/salary.pdf", "Music/demo.rpp", ".keys/secret", "Library/Private/", "Applications/Example.app/", "Trash/old/", "Ori Workspaces/Agents/", "DAW.app/", "node_modules/Tool/", "__pycache__/", "__MACOSX/")
	if err := os.Symlink(filepath.Join(home, "Elsewhere"), filepath.Join(home, "Alias")); err != nil {
		t.Fatal(err)
	}
	list, err := h.CategoryLocations(t.Context(), "owner")
	if err != nil {
		t.Fatal(err)
	}
	if list.HomePath != home {
		t.Fatalf("listed %q, want %q", list.HomePath, home)
	}
	choices := list.Locations
	keys := map[string]string{}
	for _, c := range choices {
		if !strings.HasPrefix(c.Key, "home:") || strings.Contains(c.Key, c.Name) {
			t.Fatal(c)
		}
		keys[c.Name] = c.Key
	}
	if len(choices) != 3 || keys["Projects"] == "" || keys["Tax Returns"] == "" || keys["Elsewhere"] == "" {
		t.Fatal(choices)
	}
	scan, err := h.ScanCategories(t.Context(), "owner", []string{"documents", "desktop", "downloads", keys["Tax Returns"], keys["Projects"]})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, f := range scan.Folders {
		got[filepath.Base(f.Path)] = f.Category
	}
	if !reflect.DeepEqual(got, map[string]string{"Projects": "", "Tax Returns": "Tax", "Studio": "Music"}) || len(scan.HomeLocations) != 2 || len(scan.Warnings) > 0 {
		t.Fatalf("%+v", scan)
	}
	for _, invalid := range []string{"home", "home:../Elsewhere", filepath.Join(home, "Elsewhere"), "home:" + strings.Repeat("x", 64)} {
		if _, err := h.ScanCategories(t.Context(), "owner", []string{invalid}); err == nil {
			t.Fatal("accepted", invalid)
		}
	}
	if _, err := h.ScanCategories(t.Context(), "another", []string{keys["Projects"]}); !errors.Is(err, ErrCategoryLocationChanged) {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(home, "Projects"), filepath.Join(home, "Old")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(home, "Projects"), 0o750); err != nil {
		t.Fatal(err)
	}
	if _, err := h.ScanCategories(t.Context(), "owner", []string{keys["Projects"]}); !errors.Is(err, ErrCategoryLocationChanged) {
		t.Fatal("replacement accepted", err)
	}
}

func TestHomeCategoriesDiscoverNamesWithoutLocalFileSamples(t *testing.T) {
	h, _ := scanFixture(t, "Documents/Studio Tools/Presets/Piano/A/B/C/sound.wav", "Documents/Studio Tools/take.wav", "Desktop/Private/other.wav")
	roots := []string{"documents"}
	local, err := h.ScanCategories(t.Context(), "owner", roots)
	if err != nil || len(local.Folders) != 1 || local.Folders[0].Category != "Music" || len(local.Skipped) != 1 {
		t.Fatal(local, err)
	}
	d, err := h.DiscoverCategoryNames(t.Context(), "owner", roots)
	if err != nil || len(d.Folders) != 1 || d.Folders[0].ID != local.Folders[0].ID || d.Folders[0].Category != "" || len(d.Skipped)+len(d.Warnings) != 0 {
		t.Fatal(d, err)
	}
	if _, err := h.DiscoverCategoryNames(t.Context(), "owner", []string{"../Desktop"}); err == nil {
		t.Fatal("escaped approved roots")
	}
}
