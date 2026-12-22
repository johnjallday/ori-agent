package filesearch

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestChosenSubfolderHonorsAncestorDenialsWithoutGrantingAccess(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	project := filepath.Join(f.docs, "Project")
	linked := filepath.Join(project, "Linked")
	denied := []string{"Project/Private/deeper", "Project/Linked/deeper", "Nested/Child", "node_modules/tools", ".hidden/item", "agent_settings.json/data", "Bundle.app/x"}
	for _, path := range denied {
		must(t, os.MkdirAll(filepath.Join(f.docs, path), 0700))
	}
	must(t, os.WriteFile(filepath.Join(f.docs, "Nested", "workspace.json"), nil, 0600))
	must(t, os.Symlink(project, filepath.Join(f.docs, "Shortcut")))
	_, err := f.DB.ExecContext(ctx, `INSERT INTO filename_sources(id,owner,root,witness,generation,state) VALUES('parent','local',?,'w',1,'ready');
	 INSERT INTO library_sources(source,epoch,exclusions,snapshot) VALUES('parent','e','["Project/Private","Sibling"]','no index')`, f.docs)
	must(t, err)
	pick := func(path string) (AwayRoot, error) {
		return f.ChosenRoot(ctx, "local", path, []string{linked, linked})
	}
	for _, path := range append(denied, "Shortcut", "Project/Private", "Nested", "Project/Linked") {
		if _, err := pick(filepath.Join(f.docs, path)); err == nil {
			t.Errorf("should deny %s", path)
		}
	}
	for _, path := range []string{f.home, filepath.Join(f.home, "Library"), filepath.Join(f.home, "Workspaces")} {
		must(t, os.MkdirAll(path, 0700))
		if _, err := pick(path); err == nil {
			t.Errorf("should deny %s", path)
		}
	}
	root, err := pick(project)
	must(t, err)
	if root.Witness == "" || root.Label != "~/Documents/Project" || !slices.Equal(root.Exclude, []string{"Linked", "Private"}) {
		t.Fatal(root)
	}
	alias := filepath.Join(f.home, "Shortcut to workspace")
	must(t, os.Symlink(linked, alias))
	root, err = f.ChosenRoot(ctx, "local", project, []string{alias})
	must(t, err)
	if !slices.Contains(root.Exclude, "Linked") {
		t.Fatal("workspace link did not deny its physical target", root)
	}
	if _, err := f.ChosenRoot(ctx, "local", filepath.Join(linked, "deeper"), []string{alias}); !errors.Is(err, ErrOverlap) {
		t.Fatal(err)
	}
	var count int
	must(t, f.DB.QueryRow(`SELECT count(*) FROM filename_sources`).Scan(&count))
	if count != 1 {
		t.Fatal("picking registered a search source")
	}
}
