package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspacecontinuity"
)

func guideFolder(t *testing.T) (*FileStore, *Workspace, BaseGuideFile) {
	t.Helper()
	s, err := NewFileStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ws := newTestWorkspace("base", "Travel")
	ws.Kind, ws.OwnerUserID = "group", "local"
	if err = s.Save(ws); err != nil {
		t.Fatal(err)
	}
	target, data, err := s.ReadBaseGuideFile(t.Context(), ws, false)
	if err != nil || target.Exists || target.FolderID == "" || data != nil || target.Path != filepath.Join(s.BasePath(), "travel", "BASE.md") {
		t.Fatal(target, err)
	}
	return s, ws, target
}

func TestBaseGuideFileGuardsExclusiveCreationAndReplacement(t *testing.T) {
	s, ws, target := guideFolder(t)
	for _, text := range []string{"first report", "owner update"} {
		err := s.CommitBaseGuideFile(t.Context(), ws, target, []byte("outdated"), func(publish func() error) error {
			if err := os.WriteFile(target.Path, []byte(text), 0600); err != nil {
				t.Fatal(err)
			}
			return publish()
		})
		if !errors.Is(err, ErrSourceChanged) {
			t.Fatal(err)
		}
		fresh, data, err := s.ReadBaseGuideFile(t.Context(), ws, true)
		if err != nil || string(data) != text || fresh.Digest != workspacecontinuity.Digest(data) {
			t.Fatal(fresh, string(data), err)
		}
		target = fresh
	}
	if !ContainedEntryExcluded("base.MD") {
		t.Fatal("guide exposed to ordinary linked reads")
	}
}

func TestBaseGuideFileNeverFollowsWorkspaceSubstitution(t *testing.T) {
	s, ws, target := guideFolder(t)
	folder := filepath.Dir(target.Path)
	old := folder + "-old"
	if err := os.Rename(folder, old); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(old, folder); err != nil {
		t.Fatal(err)
	}
	refused := func() {
		t.Helper()
		err := s.CommitBaseGuideFile(t.Context(), ws, target, []byte("guide"), func(func() error) error { t.Fatal("reached approval transaction"); return nil })
		if err == nil {
			t.Fatal("accepted unreviewed destination")
		}
	}
	refused()
	if err := os.Remove(folder); err != nil {
		t.Fatal(err)
	}
	// Even substituting a directory with a copy of the right workspace
	// record cannot redirect an already reviewed save.
	if err := os.Mkdir(folder, 0750); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(old, WorkspaceConfigFile))
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(folder, WorkspaceConfigFile), raw, 0600); err != nil {
		t.Fatal(err)
	}
	refused()
	for _, p := range []string{folder, old} {
		if _, err := os.Stat(filepath.Join(p, "BASE.md")); !os.IsNotExist(err) {
			t.Fatal(err)
		}
	}
}

func TestBaseGuideFileRefusesExternalLocationAndProjectAnchors(t *testing.T) {
	s, ws, _ := guideFolder(t)
	ws.SetSharedData(AnchorDirectoryReferenceIDKey, "source")
	if _, _, err := s.ReadBaseGuideFile(t.Context(), ws, true); !errors.Is(err, ErrSourceOutside) {
		t.Fatal(err)
	}
	external := newTestWorkspace("external", "Elsewhere")
	external.Kind, external.OwnerUserID = "group", "local"
	if err := s.SaveAt(external, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.ReadBaseGuideFile(t.Context(), external, true); !errors.Is(err, ErrSourceOutside) {
		t.Fatal(err)
	}
}

func TestBaseGuideFileIsPartOfWorkspaceContinuity(t *testing.T) {
	s, ws, target := guideFolder(t)
	folder := filepath.Dir(target.Path)
	before, err := ContinuityFolderSignature(t.Context(), folder)
	if err != nil {
		t.Fatal(err)
	}
	write := func(publish func() error) error { return publish() }
	if err = s.CommitBaseGuideFile(t.Context(), ws, target, []byte("Approved summary"), write); err != nil {
		t.Fatal(err)
	}
	after, err := ContinuityFolderSignature(t.Context(), folder)
	if err != nil || after == before {
		t.Fatal("guide missing from workspace continuity", err)
	}
}
