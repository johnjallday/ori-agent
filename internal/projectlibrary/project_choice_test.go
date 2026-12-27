package projectlibrary

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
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

func TestReviewedProjectPreservesGoalWithoutTicketsOrImplicitFileChoice(t *testing.T) {
	a, scope, _, store, _, plugins := activationFixture(t)
	svc := NewActivationService(a, realActivationCreator(t, scope, store, plugins))
	choice, err := a.ChooseProject(t.Context(), scope, "alternates")
	if err != nil {
		t.Fatal(err)
	}
	plan := ProjectReview{Choice: choice, Digest: strings.Repeat("a", 64)}
	if _, err := svc.ReviewProject(t.Context(), scope, "alternates", "", "name", "goal", plan); err == nil {
		t.Fatal("picked a default take")
	}
	r, err := svc.ReviewProject(t.Context(), scope, "alternates", "Take A.rpp", "name", "goal", plan)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Commit(t.Context(), scope, "alternates", r.Token, "ordinary"); err == nil {
		t.Fatal("ordinary Open consumed a project review")
	}
	for range 2 {
		result, err := svc.CommitProject(t.Context(), scope, "alternates", r.Token, "reviewed", plan.Digest)
		if err != nil || result.WorkspaceID != r.ChildID {
			t.Fatalf("activation %+v %v", result, err)
		}
		if err := a.CheckProject(scope, "alternates", r.Token, plan.Digest, r.ChildID); err != nil {
			t.Fatal(err)
		}
		child, err := store.Get(result.WorkspaceID)
		if err != nil || child.Name != "name" || child.Mission != "goal" || child.GoalFirstRunPending || len(child.Tasks) != 0 ||
			child.ParentID != scope.HomeID || len(child.DirectoryReferences) != 1 || child.DirectoryReferences[0].Path != choice.Folder {
			t.Fatalf("unexpected child %v %+v", err, child)
		}
	}
	other, err := svc.ReviewProject(t.Context(), scope, "alternates", "Take A.rpp", "second", "", plan)
	if err == nil || other.Token != "" {
		t.Fatal("second creation offered")
	}
}
