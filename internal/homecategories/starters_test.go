package homecategories

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSoftwareProjectsRespectMarkersExclusionsAndCorrections(t *testing.T) {
	ctx := t.Context()
	b := Boundary{Home: t.TempDir(), Scope: "mine", Category: "Software"}
	path := writeClue(t, b.Home, "Code/one/go.mod", "")
	skip := writeClue(t, b.Home, "Code/one/private/hidden.go", "")
	writeClue(t, b.Home, "Code/two/.git/HEAD", "")
	writeClue(t, b.Home, "Code/three/.git", "invalid")
	writeClue(t, b.Home, "Code/three/package.json", "")
	writeClue(t, b.Home, "Code/software/main.go", "")
	b.Excluded = []Location{b.location(filepath.Dir(skip))}
	look, err := b.Inspect(ctx, []Location{b.location(filepath.Join(b.Home, "Code"))})
	if err != nil {
		t.Fatal(err)
	}
	d := Document{}
	d.RememberLook(b, look)
	rows, links, partial, _ := d.SoftwareProjects(ctx, b)
	if !partial || len(rows) != 2 || len(links) != 1 || links[0] != "three" {
		t.Fatal(rows, links, partial)
	}
	for _, p := range rows {
		if p.Restricted != (p.Folder.Path == filepath.Dir(path)) {
			t.Fatal(p)
		}
		if p.Marker.Name == ".git" && d.Dismiss(b.Category, p.Folder.ID) != nil {
			t.Fatal(p)
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if got, _, _, _ := d.SoftwareProjects(ctx, b); len(got) != 0 {
		t.Fatal(got)
	}
}

func TestSoftwareProjectsCannotRebindFirstLookToAReplacement(t *testing.T) {
	b := Boundary{Home: t.TempDir(), Scope: "mine", Category: "Software"}
	path := filepath.Dir(writeClue(t, b.Home, "project/go.mod", ""))
	loc := b.location(path)
	if _, err := b.CurrentInfo(loc); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, path+"-old"); err != nil {
		t.Fatal(err)
	}
	writeClue(t, b.Home, "project/go.mod", "")
	if _, err := b.CurrentInfo(loc); err == nil {
		t.Fatal("used replacement as the review target")
	}
}
