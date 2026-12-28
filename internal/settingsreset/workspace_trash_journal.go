package settingsreset

import (
	"context"
	"path/filepath"
	"slices"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// One durable intent covers the exact batch. Recovery can distinguish each
// original directory from its one allowed destination even after a crash
// between two moves. A completed result never authorizes a second move.
type trashJournal struct {
	archiveJournal
	DestinationID archiveIdentity `json:"destination_id"`
}

func (j *journal) trashConsent() string {
	return archiveHash(struct {
		Installation, PreviewID, OperationID, Scope, RequestID string
		Review                                                 *WorkspaceFolderReview
		Target                                                 *workspaceTrashEvidence
	}{j.Plan.Installation, j.Plan.Preview.ID, j.Operation.ID, j.Plan.Preview.ScopeDigest, j.RequestID, j.Plan.Preview.WorkspaceFolders, j.Plan.Evidence.WorkspaceTrash})
}

func (j *journal) trashBaseline() string {
	return archiveHash(struct {
		Consent, Remainder string
		Protected          []protectedDigest
		Targets            []resolvedTarget
	}{j.Trash.Consent, j.Trash.Remainder, j.Plan.Evidence.ProtectedDigests, j.Plan.Targets})
}

func captureTrashBaseline(ctx context.Context, j *journal) error {
	digest, err := j.Plan.Evidence.digestTrashRemainder(ctx)
	if err != nil {
		return err
	}
	j.Trash.Remainder = digest
	j.Trash.Baseline = j.trashBaseline()
	return nil
}

func validateTrashJournal(j *journal) error {
	e, review, t, result := j.Plan.Evidence.WorkspaceTrash, j.Plan.Preview.WorkspaceFolders, j.Trash, j.Operation.WorkspaceTrash
	if e == nil && review == nil && t == nil && result == nil {
		return nil
	}
	op := j.Operation
	if e == nil || review == nil || t == nil || result == nil || op.Intent != IntentStartFresh || j.Archive != nil || !review.Trash ||
		!j.Plan.Evidence.WorkspaceRootConfirmed || !slices.Contains(j.Plan.Evidence.ProtectedPaths, e.Root) ||
		e.Root != review.Root || !e.RootID.valid() || !filepath.IsAbs(e.Trash) || filepath.Clean(e.Trash) != e.Trash ||
		containsPath(e.Root, e.Trash) || containsPath(e.Trash, e.Root) || !validArchiveDigest(e.Inventory) ||
		len(e.Folders) == 0 || len(e.Folders) != len(review.Folders) || result.Count != len(e.Folders) || t.Consent != j.trashConsent() {
		return ErrJournalInvalid
	}
	seen := map[string]bool{}
	for i, f := range e.Folders {
		if seen[f.Slug] || review.Folders[i] != f.Slug || !workspace.IsCanonicalWorkspaceSlug(f.Slug) || workspace.IsReservedTopLevelSlug(f.Slug) ||
			!f.Identity.valid() || f.Identity.Device != e.RootID.Device || !validArchiveDigest(f.Contents) {
			return ErrJournalInvalid
		}
		seen[f.Slug] = true
	}
	if t.Remainder != "" || t.Baseline != "" {
		if !validArchiveDigest(t.Remainder) || t.Baseline != j.trashBaseline() || op.State == StatePreparing {
			return ErrJournalInvalid
		}
	} else if t.Stage != archivePending || (op.State != StatePreparing && op.State != StateBlocked) {
		return ErrJournalInvalid
	}
	if t.Stage != archivePending && (!t.DestinationID.valid() || t.DestinationID.Device != e.RootID.Device) {
		return ErrJournalInvalid
	}
	if t.Stage == archiveVerified {
		if result.Outcome != OutcomeCompleted || op.State == StatePreparing || op.State == StateAwaitingRestart || op.State == StateCanceled {
			return ErrJournalInvalid
		}
		return nil
	}
	if !allResultsPending(op.Results) || (t.Stage != archivePending && t.Stage != archiveIntent) ||
		(t.Stage == archiveIntent && op.State != StateApplying && op.State != StateBlocked) ||
		(t.Stage == archivePending && t.DestinationID != (archiveIdentity{})) {
		return ErrJournalInvalid
	}
	switch op.State {
	case StatePreparing, StateAwaitingRestart, StateApplying, StateCanceled:
		if result.Outcome != OutcomePending {
			return ErrJournalInvalid
		}
	case StateBlocked:
		if result.Outcome != OutcomeFailed {
			return ErrJournalInvalid
		}
	default:
		return ErrJournalInvalid
	}
	return nil
}
