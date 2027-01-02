package homecategories

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGoalHintsRespectCorrectionsExclusionsAndIdentity(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Scope: "owner", Category: "Music Production"}
	d := Document{Corrections: map[string]string{}, Dismissals: map[string]map[string]bool{b.Category: {}}}
	add := func(name, category string) Location {
		path := filepath.Join(b.Home, name)
		if err := os.MkdirAll(path, 0750); err != nil {
			t.Fatal(err)
		}
		loc := b.location(path)
		d.Review.Folders = append(d.Review.Folders, Folder{loc.ID, loc.Path, category})
		return loc
	}
	project := add("REAPER Projects", "")
	add("Projects", "")
	add("Musical instruments", "")
	add("Old recordings", "Archive")
	d.Corrections[add("Studio", "").ID] = ""
	d.Dismissals[b.Category][add("Audio", "").ID] = true
	excluded := add("Sessions", "")
	add("Sessions/Album", "")
	d.Looks = map[string]SavedLook{b.Category: {Excluded: []Location{excluded}}}
	other := add("New Album", "")
	group := add("Band", b.Category)
	hints, skipped := d.GoalHints(t.Context(), b, []string{project.ID, group.ID})
	if skipped || len(hints) != 2 || hints[0].Folder != project || !strings.Contains(hints[0].Reason, "reaper") || hints[1].Folder != group {
		t.Fatal(hints, skipped)
	}
	hints, skipped = d.GoalHints(t.Context(), b, nil)
	if skipped || len(hints) != 3 || hints[1].Folder != other || d.Review.Folders[0].Category != "" {
		t.Fatal(hints, skipped)
	}
	b.Category = "Printmaking"
	if hints, _ := d.GoalHints(t.Context(), b, nil); len(hints) != 0 {
		t.Fatal(hints)
	}
	b.Category = "Music Production"
	if err := os.Rename(project.Path, project.Path+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(project.Path, 0750); err != nil {
		t.Fatal(err)
	}
	if hints, skipped := d.GoalHints(t.Context(), b, nil); !skipped || len(hints) != 2 || b.CurrentSelection([]Location{project}) {
		t.Fatal(hints, skipped)
	}
}

func TestGoalSelectionChecksExclusionsBeforeProjectEvidence(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Scope: "owner", Category: "Music Production"}
	dir := filepath.Join(b.Home, "Songs")
	path := filepath.Join(dir, "Private.logicx")
	if err := os.MkdirAll(path, 0750); err != nil {
		t.Fatal(err)
	}
	roots := []Location{b.location(dir)}
	b.Excluded = []Location{b.location(path)}
	if !b.CurrentSelection(roots) {
		t.Fatal("valid selection rejected")
	}
	look, err := b.Inspect(t.Context(), roots)
	if err != nil || len(look.Matches()) != 0 || look.Rows[0].Files != 0 {
		t.Fatal(err, look)
	}
	if err := os.Rename(path, path+"-old"); err != nil {
		t.Fatal(err)
	}
	if b.CurrentSelection(roots) {
		t.Fatal("moved exclusion accepted")
	}
}
