package personalassistant

import (
	"context"
	"path/filepath"

	"github.com/johnjallday/ori-agent/internal/folderdigest"
)

// ReviewSelectedSoftware is the explicit read after the Ideas disclosure.
// The caller supplies a single host-verified marker, never a parent survey,
// browser path, chip or queue. Retain only a live hold for the normal review.
func (s *FolderDigestService) ReviewSelectedSoftware(ctx context.Context, owner KnowledgeBinding, path, identity string, marker folderdigest.Marker) (string, error) {
	if s == nil || s.store == nil || identity == "" || !s.softwareSetupAvailable() {
		return "", ErrFolderReviewUnavailable
	}
	b, err := s.store.Binding(ctx, owner.UserID)
	if err != nil || b != owner || b.Paused {
		return "", ErrRepairNeeded
	}
	candidate := folderdigest.Candidate{Path: path, Name: filepath.Base(path), IsRoot: true, Marker: &marker, FileCount: -1}
	if marker.Repository {
		candidate.Repository = folderdigest.RepositoryDirectory
	}
	v := folderdigest.Verdict{Kind: folderdigest.KindProject, Root: candidate, Projects: []folderdigest.Candidate{candidate}, Reason: marker.Label}
	offer := buildFolderOffer(v, folderdigest.Result{Root: path, Name: candidate.Name}, "", s.now(), s.deps.NewID())
	offer.RootIdentity, offer.SubjectIdentity = identity, identity
	if !isSoftwareOffer(offer) || s.validateReviewPath(offer, homePathEntry(offer, path)) != "" {
		return "", ErrFolderPathLost
	}
	_, err = s.store.Mutate(ctx, owner.UserID, func(d *FolderDigestDocument) error {
		if d.Pending() != nil || d.Tombstone(offer.Subject.Key) != nil {
			return ErrFolderReviewPending
		}
		d.Offers = append(d.Offers, offer)
		pruneFolderDigest(d)
		return nil
	})
	if err != nil {
		return "", err
	}
	s.rememberPath(offer.ID, path)
	_, err = s.ReviewSoftware(ctx, owner.UserID, offer.ID, FolderSoftwareReviewInput{RequestID: s.deps.NewID()})
	return offer.ID, err
}
