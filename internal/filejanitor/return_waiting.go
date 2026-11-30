package filejanitor

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Waiting is not a filing choice or a permanent skip. Keep its version so
// two visits cannot unknowingly overwrite one another's reason.
type waitingNote struct {
	Identity       string `json:"identity"`
	Version        string `json:"version"`
	FingerprintKey string `json:"fingerprint_key"`
	Reason         string `json:"reason"`
}
type WaitingEdit struct {
	Scan    string `json:"scan"`
	File    string `json:"file"`
	Version string `json:"version,omitempty"`
	Action  string `json:"action"`
	Reason  string `json:"reason,omitempty"`
}

func (r WaitingEdit) valid() bool {
	return r.Scan != "" && len(r.File) == 32 && ((r.Action == "return" && r.Version != "" && r.Reason == "") ||
		r.Action == "wait" && r.Reason != "" && utf8.RuneCountInString(r.Reason) <= 120 && strings.IndexFunc(r.Reason, func(c rune) bool { return unicode.IsControl(c) || isBidiControl(c) }) < 0)
}

func (s *Service) EditWaiting(ctx context.Context, owner, id string, r WaitingEdit) error {
	r.Reason = strings.TrimSpace(r.Reason)
	if !r.valid() {
		return ErrInvalidAction
	}
	root, scope, err := s.returnScope(owner, id)
	if err != nil {
		return err
	}
	unlock := lockRoot(root.Path)
	defer unlock()
	_, err = s.store.UpdateScanState(id, func(state *ScanState) error {
		_, again, err := s.returnScope(owner, id)
		h := state.ReturnHistory
		if err != nil || ctx.Err() != nil || scope != again || h == nil || h.Scope != scope || h.Latest.ID != r.Scan {
			return ErrReviewConflict
		}
		for _, f := range h.Latest.Files {
			fp := f.Fingerprint
			if fp.Key() != r.File {
				continue
			}
			if f.Identity == "" || ValidateFileName(fp.Name) != nil {
				return ErrReviewUnavailable
			}
			path := filepath.Join(root.Path, fp.Name)
			info, err := os.Lstat(path) // #nosec G304 G703 -- validated single name from scoped scan, metadata only
			if err != nil || !info.Mode().IsRegular() || returnIdentity(path, info) != f.Identity || fingerprintFor(fp.Name, info).Key() != r.File {
				return ErrReviewConflict
			}
			note := h.Waiting[fp.Name]
			if note.Version != r.Version || (note.Version != "" && note.Identity != f.Identity) {
				return ErrReviewConflict
			}
			if r.Action == "return" {
				delete(h.Waiting, fp.Name)
				return nil
			}
			if state.IsSkipped(fp) {
				return ErrReviewConflict
			} // do not reinterpret "stop asking"
			if note.Version == "" && len(h.Waiting) >= maxReturnFiles {
				return ErrReviewBounds
			}
			if err := s.excludeWaitingCandidates(state, root, fp); err != nil {
				return err
			}
			if h.Waiting == nil {
				h.Waiting = make(map[string]waitingNote)
			}
			h.Waiting[fp.Name] = waitingNote{Identity: f.Identity, Version: uuid.NewString(), FingerprintKey: r.File, Reason: r.Reason}
			return nil
		}
		return ErrReviewConflict
	})
	return err
}

// Retire even older still-actionable versions of this source. A saved draft,
// old preview or pinned shelf cannot file it after the note is saved. Returning
// needs a new scan; neither operation revives an old selection.
func (s *Service) excludeWaitingCandidates(state *ScanState, root ManagedRoot, fp Fingerprint) error {
	batches := map[string]bool{}
	touched := map[string]bool{}
	for _, b := range state.Batches {
		if b.RootID == root.Generation {
			batches[b.ID] = true
		}
	}
	for i := range state.Candidates {
		c := &state.Candidates[i]
		if !batches[c.BatchID] || c.Name != fp.Name || c.Fingerprint.FileID != fp.FileID || !c.Actionable() {
			continue
		}
		prev := *c
		c.State, c.Decision, c.DecidedAt = CandidateSkipped, DecisionSkip, s.clock()
		c.StateReason = "Set aside for a later review."
		c.DecisionCategory, c.DecisionGroupID = "", ""
		if err := reconcileLegacyDraftDecision(state, prev, *c, DecisionSkip); err != nil {
			return err
		}
		touched[c.BatchID] = true
	}
	for batch := range touched {
		resummarizeBatch(state, batch)
		invalidateBatchApprovals(state, batch)
	}
	return nil
}
