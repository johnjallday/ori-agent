package filejanitor

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// This file joins the pieces into the two scan entry points the user has:
//
//   • TestScan — the harmless setup check. It reports what a real scan would
//     consider and creates nothing (FR-23).
//   • ScanNow  — a real scan that persists one reviewable batch (FR-42).
//
// Both run the identical eligibility, settling, classification, fingerprint,
// and deduplication path. That is the point of having one Scanner: a file the
// test scan calls ineligible cannot become actionable through a different
// entry point, and later automatic scans (group 5) join here too.

// CandidatePreview is one line of a test scan's report. It is deliberately not
// a candidate: it has no ID, is not persisted, and nothing can be approved from
// it.
type CandidatePreview struct {
	Name       string         `json:"name"`
	Extension  string         `json:"extension,omitempty"`
	MIMEType   string         `json:"mime_type,omitempty"`
	Size       int64          `json:"size"`
	ModifiedAt time.Time      `json:"modified_at"`
	Category   Category       `json:"category"`
	Reason     string         `json:"reason,omitempty"`
	Confidence ConfidenceBand `json:"confidence,omitempty"`
	// NeedsReview marks a file the deterministic pass could not place.
	NeedsReview bool `json:"needs_review,omitempty"`
}

// ScanReport is a test scan's outcome: what would be proposed, and what would
// be passed over and why.
type ScanReport struct {
	Eligible   []CandidatePreview      `json:"eligible"`
	Ineligible []IneligibleObservation `json:"ineligible,omitempty"`
	ScannedAt  time.Time               `json:"scanned_at"`
	// Counts mirror the batch summary so the setup card and the review surface
	// describe a scan the same way.
	EligibleCount    int `json:"eligible_count"`
	IneligibleCount  int `json:"ineligible_count"`
	NeedsReviewCount int `json:"needs_review_count"`
}

// SetScanner overrides the service's scanner. Tests use it to pin the clock;
// production wiring leaves the default in place.
func (s *Service) SetScanner(scanner *Scanner) {
	if s != nil && scanner != nil {
		s.scanner = scanner
	}
}

// scannerFor returns the service's scanner, building the default one lazily so
// a Service constructed without an explicit scanner still works.
func (s *Service) scannerFor() *Scanner {
	if s.scanner == nil {
		s.scanner = NewScanner(s.store, s.workspaces)
	}
	return s.scanner
}

// requireConfigured loads settings and refuses to scan a workspace whose setup
// is incomplete. Scanning is one of the things setup gates (FR-6).
func (s *Service) requireConfigured(workspaceID string) (JanitorSettings, error) {
	settings, err := s.store.LoadSettings(workspaceID)
	if err != nil {
		return JanitorSettings{}, err
	}
	if !settings.IsSetUp() {
		return JanitorSettings{}, setupErr(CodeNotConfigured, "Choose a folder for this workspace before scanning.", RepairChooseFolder, nil)
	}
	return settings, nil
}

// TestScan reports what a scan would find without creating anything.
//
// It writes nothing at all — not even a settling observation. A check the user
// runs to see whether setup worked must not quietly change what a later real
// scan would do.
func (s *Service) TestScan(workspaceID string) (ScanReport, error) {
	settings, err := s.requireConfigured(workspaceID)
	if err != nil {
		return ScanReport{}, err
	}
	state, err := s.store.LoadScanState(workspaceID)
	if err != nil {
		return ScanReport{}, err
	}
	// Match the real scan's exclusions without persisting a snapshot or
	// advancing a review. Older or unrelated scopes have no waiting notes.
	var snapshot *returnScan
	if h := state.ReturnHistory; h != nil && len(h.Waiting) > 0 && documentsFolder(settings.RootPath) {
		ws, err := s.readWorkspace(workspaceID)
		if err != nil {
			return ScanReport{}, err
		}
		owner := ws.OwnerUserID
		if owner == "" {
			owner = userprofile.LocalUserID
		}
		if _, scope, err := s.returnScope(owner, workspaceID); err == nil && scope == h.Scope {
			snapshot = &returnScan{waiting: h.Waiting}
		}
	}
	result, err := s.scannerFor().scan(settings, state, ScanSourceTest, nil, snapshot)
	if err != nil {
		return ScanReport{}, err
	}

	report := ScanReport{
		ScannedAt:       result.ScannedAt,
		Ineligible:      result.Ineligible,
		IneligibleCount: len(result.Ineligible),
	}
	for _, candidate := range result.Eligible {
		classification := ClassifyMetadata(candidate)
		classification.Apply(&candidate)
		if candidate.NeedsReview {
			report.NeedsReviewCount++
		}
		report.Eligible = append(report.Eligible, CandidatePreview{
			Name:        candidate.Name,
			Extension:   candidate.Extension,
			MIMEType:    candidate.MIMEType,
			Size:        candidate.Size,
			ModifiedAt:  candidate.ModifiedAt,
			Category:    candidate.Category,
			Reason:      candidate.Reason,
			Confidence:  candidate.Confidence,
			NeedsReview: candidate.NeedsReview,
		})
	}
	report.EligibleCount = len(report.Eligible)
	return report, nil
}

// ScanNow runs a real scan and persists its result as one reviewable batch.
//
// A scan that finds nothing new creates no batch: an empty batch would be
// noise in history and, later, a notification about nothing (FR-105). The
// returned bool reports whether a batch was created.
func (s *Service) ScanNow(workspaceID string, source ScanSource) (JanitorBatch, bool, error) {
	// An explicit fresh scan supersedes an unconfirmed initial attempt, without
	// changing its saved access, mode, or monitoring. It is not an old-confirmation
	// replay and must not leave a permanent initial-result warning afterward.
	var stopped *JanitorSettings
	if source == ScanSourceManual {
		settings, err := s.store.LoadSettings(workspaceID)
		if err != nil {
			return JanitorBatch{}, false, err
		}
		if settings.StoppedStationPart != "" {
			stopped = &settings
		}
		if p := settings.SetupPreparation; p != nil && settings.IsSetUp() {
			_, found, err := s.preparedScanReceipt(workspaceID, *p)
			if err != nil {
				var domainError *SetupError
				if !errors.As(err, &domainError) || domainError.Code != CodeInitialReceiptUnavailable {
					return JanitorBatch{}, false, err
				}
			}
			if !found {
				if _, err := s.store.UpdateSettings(workspaceID, func(current *JanitorSettings) error {
					if err := requirePreparation(*current, p.ID); err != nil {
						return err
					}
					invalidateSetupPreparation(current)
					return nil
				}); err != nil {
					return JanitorBatch{}, false, err
				}
			}
		}
	}
	batch, created, _, err := s.scanNow(workspaceID, source, nil)
	if err == nil && stopped != nil {
		_, err = s.store.UpdateSettings(workspaceID, func(current *JanitorSettings) error {
			if current.RootID == stopped.RootID && current.UpdatedAt.Equal(stopped.UpdatedAt) {
				current.StoppedStationPart = ""
			}
			return nil
		})
	}
	return batch, created, err
}

var ErrScanOperationConflict = fmt.Errorf("scan operation no longer matches File Janitor state")

type ScanOperationRequest struct {
	Context context.Context
	// PreparationID is optional for legacy/assistant-led callers; when set,
	// the accepted setup must still be current under the scan-state lock.
	PreparationID string
	OperationID   string
	RootID        string
	PrivacyMode   ContentMode
	// Server-memory proof; persisted dispatch intent alone cannot authorize a retry.
	FreshPreparationAttempt bool
}

// ScanNowOperation runs or replays one operation-specific metadata scan. Its
// receipt is persisted in the same atomic scan-state write as the batch,
// candidates, settling observations, or successful no-eligible outcome.
func (s *Service) ScanNowOperation(workspaceID string, source ScanSource, request ScanOperationRequest) (ScanOperationReceipt, error) {
	request.OperationID = strings.TrimSpace(request.OperationID)
	request.RootID = strings.TrimSpace(request.RootID)
	if request.OperationID == "" || request.RootID == "" || request.PrivacyMode != ContentModeMetadataOnly {
		return ScanOperationReceipt{}, ErrScanOperationConflict
	}
	_, _, receipt, err := s.scanNow(workspaceID, source, &request)
	return receipt, err
}

func (s *Service) scanNow(workspaceID string, source ScanSource, operation *ScanOperationRequest) (JanitorBatch, bool, ScanOperationReceipt, error) {
	if source == ScanSourceTest {
		return JanitorBatch{}, false, ScanOperationReceipt{}, fmt.Errorf("%w: use TestScan for a test scan", ErrInvalidSettings)
	}
	settings, err := s.requireConfigured(workspaceID)
	if err != nil {
		return JanitorBatch{}, false, ScanOperationReceipt{}, err
	}

	scanner := s.scannerFor()
	var created JanitorBatch
	var persisted bool
	var receipt ScanOperationReceipt
	_, err = s.store.UpdateScanState(workspaceID, func(state *ScanState) error {
		if operation != nil {
			if existing, found := state.ScanOperation(operation.OperationID); found {
				if existing.RootID != operation.RootID || existing.PrivacyMode != operation.PrivacyMode {
					return ErrScanOperationConflict
				}
				if operation.PreparationID != "" {
					current, err := s.store.LoadSettings(workspaceID)
					if err != nil {
						return err
					}
					if err := s.validatePreparationBoundary(current, operation.PreparationID); err != nil {
						return err
					}
					if _, _, err := s.preparedScanReceipt(workspaceID, *current.SetupPreparation); err != nil {
						return err
					}
				}
				receipt = existing
				if existing.BatchID != "" {
					created, persisted = state.Batch(existing.BatchID)
				}
				return nil
			}
			// Settings and scan state use the same workspace lock. Re-read now,
			// after acquiring it, so a privacy/root change cannot race between
			// the initial configured check and filesystem enumeration.
			fresh, freshErr := s.store.LoadSettings(workspaceID)
			if freshErr != nil {
				return freshErr
			}
			if err := requirePreparation(fresh, operation.PreparationID); err != nil {
				return err
			}
			if operation.PreparationID != "" {
				// Recheck owner/capability/reference/root identity at the scan
				// boundary too, not just before watcher registration or a callback.
				if _, _, err := s.validateLinkedPreparation(workspaceID, *fresh.SetupPreparation); err != nil {
					return err
				}
				if _, _, err := s.preparedScanReceipt(workspaceID, *fresh.SetupPreparation, operation.FreshPreparationAttempt); err != nil {
					return err
				}
			}
			if fresh.RootID != operation.RootID || fresh.ContentMode != operation.PrivacyMode ||
				fresh.ContentMode != ContentModeMetadataOnly {
				return ErrScanOperationConflict
			}
			settings = fresh
		}

		// Unattended work may have queued behind a pause or removal. Check
		// again under the same workspace lock that protects revocation, before
		// enumerating even a shared root that is still linked to the workspace.
		if source == ScanSourceWatcher || source == ScanSourceDaily {
			fresh, err := s.requireConfigured(workspaceID)
			if err != nil {
				return err
			}
			if fresh.RootID != settings.RootID || fresh.Paused || fresh.ManualScansOnly() {
				return ErrReviewUnavailable
			}
			settings = fresh
		}
		// Capture inert batch provenance before scanning. A later install/root
		// must not inherit this result in a saved-state update projection.
		ws, scopeErr := s.readWorkspace(workspaceID)
		if scopeErr != nil {
			return scopeErr
		}
		if ws.CapabilityWasRemoved(workspace.CapabilityFileJanitor) {
			return ErrReviewUnavailable
		}
		var installedAt *time.Time
		if capability, ok := ws.GetInstalledCapability(workspace.CapabilityFileJanitor); ok {
			at := capability.InstalledAt
			installedAt = &at
		}
		var progress func(int, int) error
		if operation != nil && operation.PreparationID != "" {
			progress = func(n, total int) error {
				s.buildActivity.count(operation.PreparationID, n, total)
				return preparationContextError(operation.Context)
			}
		}
		var snapshot *returnScan
		var scope string
		owner := ws.OwnerUserID
		if owner == "" {
			owner = userprofile.LocalUserID
		}
		if documentsFolder(settings.RootPath) && installedAt != nil {
			root, digest, e := s.returnScope(owner, workspaceID)
			if e != nil || root.Generation != settings.RootID {
				return ErrReviewUnavailable
			}
			snapshot, scope = &returnScan{}, digest
			if h := state.ReturnHistory; h != nil && h.Scope == scope {
				snapshot.waiting = h.Waiting
			}
		}
		result, scanErr := scanner.scan(settings, *state, source, progress, snapshot)
		if scanErr != nil {
			return scanErr
		}
		if err := scanner.ObserveForSettling(settings, state); err != nil {
			return err
		}
		if operation != nil && operation.PreparationID != "" {
			if err := preparationContextError(operation.Context); err != nil {
				return err
			}
			// Lifecycle/ownership can change in the workspace store while metadata
			// is enumerated. Do not publish a batch/receipt under stale authority.
			if err := s.validatePreparationBoundary(settings, operation.PreparationID); err != nil {
				return err
			}
		}
		if snapshot != nil {
			if _, again, e := s.returnScope(owner, workspaceID); e != nil || again != scope {
				return ErrReviewConflict
			}
			state.saveReturnScan(scope, *snapshot)
		}
		if len(result.Eligible) == 0 {
			if operation != nil {
				receipt = ScanOperationReceipt{
					OperationID: operation.OperationID, RootID: operation.RootID,
					PrivacyMode: operation.PrivacyMode, Outcome: ScanOutcomeNoEligible,
					IneligibleCount: len(result.Ineligible), CompletedAt: result.ScannedAt,
				}
				state.ScanOperations = append(state.ScanOperations, receipt)
			}
			return nil
		}

		batch := JanitorBatch{
			ID: "batch-" + uuid.New().String(), WorkspaceID: workspaceID, Source: source,
			StartedAt: result.ScannedAt, CompletedAt: result.ScannedAt, Ineligible: result.Ineligible,
			RootID: settings.RootID, CapabilityInstalledAt: installedAt,
			ReviewDefaults: ReviewDefaultsFilingGroups,
		}
		candidates := make([]JanitorCandidate, 0, len(result.Eligible))
		for _, candidate := range result.Eligible {
			candidate.ID = "cand-" + uuid.New().String()
			candidate.WorkspaceID = workspaceID
			candidate.BatchID = batch.ID
			candidate.State = CandidatePending
			candidates = append(candidates, candidate)
			batch.CandidateIDs = append(batch.CandidateIDs, candidate.ID)
		}
		candidates = s.classifyBatch(context.Background(), settings, candidates)
		batch = SummarizeBatch(batch, candidates)
		state.Candidates = append(state.Candidates, candidates...)
		state.Batches = append(state.Batches, batch)
		created, persisted = batch, true
		if operation != nil {
			receipt = ScanOperationReceipt{
				OperationID: operation.OperationID, RootID: operation.RootID,
				PrivacyMode: operation.PrivacyMode, Outcome: ScanOutcomeBatch, BatchID: batch.ID,
				EligibleCount: len(candidates), IneligibleCount: len(result.Ineligible), CompletedAt: result.ScannedAt,
			}
			state.ScanOperations = append(state.ScanOperations, receipt)
		}
		return nil
	})
	if err != nil {
		return JanitorBatch{}, false, ScanOperationReceipt{}, err
	}
	return created, persisted, receipt, nil
}

func (s *Service) ScanOperationReceipt(workspaceID, operationID string) (ScanOperationReceipt, bool, error) {
	state, err := s.store.LoadScanState(workspaceID)
	if err != nil {
		return ScanOperationReceipt{}, false, err
	}
	receipt, found := state.ScanOperation(operationID)
	return receipt, found, nil
}

// ListBatches returns the workspace's batches, newest first.
func (s *Service) ListBatches(workspaceID string) ([]JanitorBatch, error) {
	state, err := s.store.LoadScanState(workspaceID)
	if err != nil {
		return nil, err
	}
	out := make([]JanitorBatch, 0, len(state.Batches))
	for i := len(state.Batches) - 1; i >= 0; i-- {
		out = append(out, state.Batches[i])
	}
	return out, nil
}

// LatestPendingBatch returns the newest batch that still has candidates
// awaiting the user, which is what the review surface opens on.
func (s *Service) LatestPendingBatch(workspaceID string) (JanitorBatch, []JanitorCandidate, bool, error) {
	state, err := s.store.LoadScanState(workspaceID)
	if err != nil {
		return JanitorBatch{}, nil, false, err
	}
	batch, found := latestCandidateBatch(state)
	if !found {
		return JanitorBatch{}, nil, false, nil
	}
	return batch, state.CandidatesFor(batch.ID), true, nil
}

func latestCandidateBatch(state ScanState) (JanitorBatch, bool) {
	for i := len(state.Batches) - 1; i >= 0; i-- {
		batch := state.Batches[i]
		if batch.State == BatchPending || batch.State == BatchPartiallyApplied {
			return batch, true
		}
	}
	return JanitorBatch{}, false
}

// LatestPendingBatchCandidates returns the candidates of the newest batch still
// awaiting the user.
func (s *Service) LatestPendingBatchCandidates(workspaceID string) (JanitorBatch, []JanitorCandidate, error) {
	batch, candidates, _, err := s.LatestPendingBatch(workspaceID)
	return batch, candidates, err
}

// BatchDetail returns one batch and its candidates.
func (s *Service) BatchDetail(workspaceID, batchID string) (JanitorBatch, []JanitorCandidate, error) {
	state, err := s.store.LoadScanState(workspaceID)
	if err != nil {
		return JanitorBatch{}, nil, err
	}
	batch, ok := state.Batch(strings.TrimSpace(batchID))
	if !ok {
		return JanitorBatch{}, nil, fmt.Errorf("%w: %s", ErrBatchNotFound, batchID)
	}
	return batch, state.CandidatesFor(batch.ID), nil
}

// ErrBatchNotFound reports a batch ID that is not in this workspace — including
// one belonging to another workspace, which is indistinguishable from unknown.
var ErrBatchNotFound = fmt.Errorf("downloads janitor batch not found")

// DecisionUpdate is one user decision submitted for review. It carries IDs and
// an allowlisted category — never a path (FR-71).
type DecisionUpdate struct {
	CandidateID string
	// Decision is "move", "skip", or "" to clear a decision. Trash is added
	// with its own confirmation path in a later group.
	Decision Decision
	// Category applies to a move decision; empty keeps the proposed category.
	Category string
}

// ApplyDecisions records the user's review decisions. It changes no file: it
// records intent, which a separate, explicitly approved apply step acts on.
func (s *Service) ApplyDecisions(workspaceID string, updates []DecisionUpdate) ([]JanitorCandidate, error) {
	if len(updates) == 0 {
		return nil, nil
	}
	settings, err := s.store.LoadSettings(workspaceID)
	if err != nil {
		return nil, err
	}
	if settings.RootPath != "" {
		unlock := lockRoot(settings.RootPath)
		defer unlock()
	}
	var changed []JanitorCandidate
	_, err = s.store.UpdateScanState(workspaceID, func(state *ScanState) error {
		fresh, err := s.store.LoadSettings(workspaceID)
		if err != nil {
			return err
		}
		if fresh.RootID != settings.RootID || fresh.RootPath != settings.RootPath {
			return ErrReviewConflict
		}
		touchedBatches := map[string]struct{}{}
		for _, update := range updates {
			index := -1
			for i := range state.Candidates {
				if state.Candidates[i].ID == strings.TrimSpace(update.CandidateID) {
					index = i
					break
				}
			}
			if index < 0 {
				return fmt.Errorf("%w: %s", ErrCandidateNotFound, update.CandidateID)
			}
			candidate := &state.Candidates[index]
			previous := *candidate
			if !candidate.Actionable() {
				return fmt.Errorf("%w: %s is %s and cannot be changed", ErrCandidateNotFound, candidate.ID, candidate.State)
			}

			switch update.Decision {
			case DecisionNone:
				candidate.Decision = DecisionNone
				candidate.DecisionCategory = ""
				candidate.DecidedAt = time.Time{}
				candidate.State = CandidatePending
			case DecisionMove:
				category := candidate.Category
				if requested := strings.TrimSpace(update.Category); requested != "" {
					definition, err := LookupCategory(requested)
					if err != nil {
						return err
					}
					category = definition.ID
				}
				if !ValidCategory(category) {
					return fmt.Errorf("%w: %q", ErrUnknownCategory, category)
				}
				candidate.Decision = DecisionMove
				candidate.DecisionCategory = category
				candidate.DecidedAt = s.clock()
				candidate.State = CandidatePending
			case DecisionSkip:
				candidate.Decision = DecisionSkip
				candidate.DecisionCategory = ""
				candidate.DecidedAt = s.clock()
				candidate.State = CandidateSkipped
				// Remember the exact file state so the same unchanged file is
				// not proposed again on the next scan.
				MarkSkipped(state, candidate.Fingerprint, s.clock())
			default:
				return fmt.Errorf("%w: unsupported decision %q", ErrInvalidCandidate, update.Decision)
			}
			candidate.DecisionGroupID = ""
			if err := reconcileLegacyDraftDecision(state, previous, *candidate, update.Decision); err != nil {
				return err
			}
			changed = append(changed, *candidate)
			touchedBatches[candidate.BatchID] = struct{}{}
		}
		for batchID := range touchedBatches {
			resummarizeBatch(state, batchID)
			invalidateBatchApprovals(state, batchID)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return changed, nil
}

// ResetSkipped forgets skip decisions so the files can be proposed again. An
// empty key resets every skipped item.
func (s *Service) ResetSkipped(workspaceID, key string) error {
	_, err := s.store.UpdateScanState(workspaceID, func(state *ScanState) error {
		ClearSkipped(state, key)
		return nil
	})
	return err
}
