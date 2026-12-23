package resourcecatalog

import (
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The rule for which workspaces may open a catalog's pop-up. The Studio in the
// fixture was linked with no knowledge of a pop-up, like one made before the
// plugin had it.
func TestServesStudio_FollowsTheStudioAndItsProviderAndWritesNothing(t *testing.T) {
	f := newCatalogFixture(t)
	folder, err := f.store.GetFolderPath(f.studio.ID)
	if err != nil {
		t.Fatal(err)
	}
	files := func() map[string]string {
		found := map[string]string{}
		for _, root := range []string{folder, f.dataDir} {
			if err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
				if err != nil || entry.IsDir() {
					return err
				}
				data, err := os.ReadFile(path)
				found[path] = string(data)
				return err
			}); err != nil {
				t.Fatal(err)
			}
		}
		return found
	}
	before := files()
	if !f.service.ServesStudio(f.studio, "reaper-plugin") {
		t.Fatal("the Studio's own plugin does not serve it")
	}
	if !maps.Equal(files(), before) {
		t.Fatal("asking changed the Studio's files")
	}
	var none *Service
	if f.service.ServesStudio(f.studio, "another-plugin") || f.service.ServesStudio(f.studio, "") ||
		f.service.ServesStudio(f.home, "reaper-plugin") || f.service.ServesStudio(nil, "reaper-plugin") ||
		none.ServesStudio(f.studio, "reaper-plugin") {
		t.Fatal("a pop-up was served outside its own Studio")
	}
	f.provider.set(func(p *fakeProvider) { p.status = ProviderStatus{Reason: ReasonProviderDisabled} })
	if f.service.ServesStudio(f.studio, "reaper-plugin") {
		t.Fatal("a switched-off plugin still serves the Studio")
	}
}

// The pop-up asks on every request and reads none of what was found, so a
// catalog that cannot be read does not take it away.
func TestServesStudio_DoesNotReadWhatWasFound(t *testing.T) {
	f := newCatalogFixture(t)
	ref, err := f.service.resolveStudio(f.studio.OwnerUserID, f.studio.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(ref.paths.observations()), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ref.paths.observations(), []byte("not a catalog"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !f.service.ServesStudio(f.studio, "reaper-plugin") {
		t.Fatal("an unreadable catalog took the pop-up away")
	}
}

func TestServesStudio_StopsInTheTrash(t *testing.T) {
	f := newCatalogFixture(t)
	if !f.service.ServesStudio(f.studio, "reaper-plugin") {
		t.Fatal("the Studio is not served before it is trashed")
	}
	f.studio.Status = workspace.StatusTrashed
	if err := f.store.Save(f.studio); err != nil {
		t.Fatal(err)
	}
	if f.service.ServesStudio(f.studio, "reaper-plugin") {
		t.Fatal("a Studio in the Trash is served")
	}
}
