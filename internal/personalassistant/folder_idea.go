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
	// Do not publish a pending offer until the disclosed read succeeds.
	// A retry must not write to a new Assistant or replace another review.
	check := func(d *FolderDigestDocument) error {
		if d.Owner != owner.owner() {
			return ErrRepairNeeded
		}
		if d.Pending() != nil || d.Tombstone(offer.Subject.Key) != nil {
			return ErrFolderReviewPending
		}
		return ctx.Err()
	}
	doc, err := s.store.Read(ctx, owner.UserID)
	if err != nil {
		return "", err
	}
	if err := check(&doc); err != nil {
		return "", err
	}
	inspection, err := s.deps.InspectSoftware(ctx, path)
	if err != nil || validateSoftwareReview(&inspection.Review) != nil || inspection.Review.EvidenceRevision == "" {
		return "", ErrFolderReviewUnavailable
	}
	offer.SoftwareReview = &inspection.Review
	if b, err := s.store.Binding(ctx, owner.UserID); err != nil || b != owner {
		return "", ErrRepairNeeded
	}
	_, err = s.store.Update(ctx, owner.UserID, doc.Version, func(d *FolderDigestDocument) error {
		if err := check(d); err != nil {
			return err
		}
		if s.validateReviewPath(offer, homePathEntry(offer, path)) != "" {
			return ErrFolderPathLost
		}
		d.Offers = append(d.Offers, offer)
		pruneFolderDigest(d)
		return nil
	})
	if err != nil {
		return "", err
	}
	s.rememberPath(offer.ID, path)
	s.holdEvidence(offer.ID, inspection.Evidence)
	return offer.ID, nil
}
