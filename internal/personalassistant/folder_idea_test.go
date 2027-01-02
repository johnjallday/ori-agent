package personalassistant

import (
	"context"
	"errors"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

func TestFolderSoftwareIdeasOnlyPublishSuccessfulReviewsToTheOriginalHQ(t *testing.T) {
	s := newSoftwareFixture(t)
	ctx := t.Context()
	owner, err := s.store.Binding(ctx, "local")
	if err != nil {
		t.Fatal(err)
	}
	path := s.set.GoNode
	identity, err := portfolioDirectoryIdentity(path)
	if err != nil {
		t.Fatal(err)
	}
	marker, _ := folderdigest.MatchMarker("go.mod", false)
	review := func() (string, error) {
		return s.service.ReviewSelectedSoftware(ctx, owner, path, identity, marker)
	}
	empty := func() {
		t.Helper()
		doc, err := s.store.Read(ctx, "local")
		if err != nil || doc.Pending() != nil || doc.Version != 0 {
			t.Fatal("stranded an offer", doc, err)
		}
	}
	s.service.deps.InspectSoftware = func(context.Context, string) (FolderSoftwareInspection, error) {
		return FolderSoftwareInspection{}, errors.New("unavailable")
	}
	if _, err := review(); !errors.Is(err, ErrFolderReviewUnavailable) {
		t.Fatal(err)
	}
	empty()
	s.service.deps.InspectSoftware = func(ctx context.Context, path string) (FolderSoftwareInspection, error) {
		s.hq.status.Workspace.FolderSlug = "other-hq"
		return s.inspect(ctx, path)
	}
	if _, err := review(); !errors.Is(err, ErrRepairNeeded) {
		t.Fatal(err)
	}
	empty()
	s.hq.status.Workspace.FolderSlug = owner.HQFolderSlug
	s.service.deps.InspectSoftware = s.inspect
	id, err := review()
	if err != nil || s.stored(t, id).SoftwareReview == nil {
		t.Fatal("retry failed", err)
	}
}
