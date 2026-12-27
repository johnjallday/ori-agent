package projectlibrary

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

func TestChooseProjectShowsEveryFileAndTracksTheSourceWithoutWriting(t *testing.T) {
	a, scope, _, file, tree, _ := activationFixture(t)
	before, _ := a.library.Read(scope)
	alternate, _ := filepath.EvalSymlinks(tree.alternate)
	choice, err := a.ChooseProject(t.Context(), scope, "alternates")
	if err != nil || choice.Folder != alternate || !slices.Equal(choice.Files, []string{"Take A.rpp", "Take B.RPP"}) || choice.Version == "" || choice.WorkspaceID != "" {
		t.Fatalf("choices %+v %v", choice, err)
	}
	after, _ := a.library.Read(scope)
	ids, _ := file.List()
	if len(ids) != 1 || before.Revision != after.Revision || len(before.Reviews) != len(after.Reviews) {
		t.Fatal("preview wrote a review or a project")
	}
	if err := a.library.SetStar(scope, "alternates", true); err != nil {
		t.Fatal(err)
	}
	starred, err := a.ChooseProject(t.Context(), scope, "alternates")
	if err != nil || starred.Version == choice.Version {
		t.Fatal("star was not bound")
	}
	if err := os.WriteFile(filepath.Join(tree.alternate, "Take B.RPP"), []byte("changed in place"), 0600); err != nil {
		t.Fatal(err)
	}
	changed, err := a.ChooseProject(t.Context(), scope, "alternates")
	if err != nil || changed.Version == starred.Version {
		t.Fatal("a changed alternative was not detected")
	}
	if _, err := a.ChooseProject(t.Context(), scope, "unsupported"); err == nil {
		t.Fatal("unsupported source")
	}
}

func TestChooseProjectOpensOnlyTheReciprocalLink(t *testing.T) {
	a, scope, _, file, _, installed := activationFixture(t)
	s := NewActivationService(a, realActivationCreator(t, scope, file, installed))
	doc, _ := a.library.Read(scope)
	review, err := s.Review(t.Context(), scope, "single", doc.Revision, "Song.rpp", "Bridge")
	if err != nil {
		t.Fatal(err)
	}
	result, err := s.Commit(t.Context(), scope, "single", review.Token, "choice-test")
	if err != nil {
		t.Fatal(err)
	}
	view, err := a.ChooseProject(t.Context(), scope, "single")
	if err != nil || view.WorkspaceID != result.WorkspaceID || len(view.Files) != 0 {
		t.Fatalf("wrong link %+v %v", view, err)
	}
	if err := file.Update(result.WorkspaceID, func(child *workspace.Workspace) error { child.OwnerUserID = "other"; return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ChooseProject(t.Context(), scope, "single"); err == nil {
		t.Fatal("broken link offered")
	}
}
