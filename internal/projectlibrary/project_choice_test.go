package projectlibrary

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectconnection"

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

func TestChooseProjectRefusesUnlistedAlternativeAndChangedPath(t *testing.T) {
	a, scope, _, _, tree, _ := activationFixture(t)
	if err := os.WriteFile(filepath.Join(tree.single, "Take B.rpp"), []byte("extra"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ChooseProject(t.Context(), scope, "single"); err == nil {
		t.Fatal("accepted a new unlisted take")
	}
	scan := projectconnection.ExistingProjectScan{Root: "/Music/Take", Candidates: []string{"a.rpp"}}
	if matchesProjectScan("/Music/Take ", scan.Candidates, scan) {
		t.Fatal("accepted a trimmed sibling")
	}
}

func TestProjectOverlapIgnoresRevokedHistoryButNotLiveNeighbors(t *testing.T) {
	now := time.Now()
	roots := map[string]Root{"old": {ID: "old", Path: "/Music", RevokedAt: &now}, "new": {ID: "new", Path: "/Music"}}
	entries := []Entry{{ID: "historical", Observations: []Observation{{RootID: "old", RelativeFolder: "Song"}}}}
	blocked := func(inactive bool) bool {
		return overlapsOtherProject("/Music/Song", "current", "new", entries, roots, map[string]bool{"old": inactive})
	}
	if blocked(false) {
		t.Fatal("revoked observation blocked a fresh listing")
	}
	roots["old"] = Root{ID: "old", Path: "/Music/Song"}
	if blocked(true) || !blocked(false) {
		t.Fatal("failed to distinguish inactive and live nested roots")
	}
}

type interruptSavedProject struct {
	*workspace.FileStore
	child string
}

func (s *interruptSavedProject) Save(ws *workspace.Workspace) error {
	if err := s.FileStore.Save(ws); err != nil {
		return err
	}
	if s.child == ws.ID {
		panic("interrupted before Home link")
	}
	return nil
}

func TestReviewedProjectResumesSavedChildBeforeHomeLinkAfterExpiry(t *testing.T) {
	a, scope, _, file, _, plugins := activationFixture(t)
	crash := &interruptSavedProject{FileStore: file}
	svc := NewActivationService(a, realActivationCreator(t, scope, crash, plugins))
	choice, err := a.ChooseProject(t.Context(), scope, "single")
	if err != nil {
		t.Fatal(err)
	}
	plan := ProjectReview{Choice: choice, Digest: strings.Repeat("b", 64)}
	r, err := svc.ReviewProject(t.Context(), scope, "single", "Song.rpp", "Saved", "Goal", plan)
	if err != nil {
		t.Fatal(err)
	}
	crash.child = r.ChildID
	commit := func() (ActivationResult, error) {
		return svc.CommitProject(t.Context(), scope, "single", r.Token, "retry", plan.Digest)
	}
	func() {
		defer func() {
			if got := recover(); got != "interrupted before Home link" {
				t.Fatalf("did not interrupt at save: %v", got)
			}
		}()
		_, _ = commit()
	}()
	saved, err := file.Get(r.ChildID)
	if err != nil || saved.GetAssistantProjectLink() != nil {
		t.Fatal("expected saved child without link", err)
	}
	crash.child = ""
	a.library.now = func() time.Time { return r.ExpiresAt.Add(time.Minute) }
	result, err := commit()
	if err != nil || result.WorkspaceID != r.ChildID || a.CheckProject(scope, "single", r.Token, plan.Digest, r.ChildID) != nil {
		t.Fatalf("recovery %+v %v", result, err)
	}
}
