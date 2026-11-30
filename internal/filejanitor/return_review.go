package filejanitor

import (
	"context"
	"os"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/knownfolder"
)

// A batch records new proposals. A return scan records observations (including
// already proposed, skipped and settling loose files), never filing authority.
const maxReturnFiles = 500

type returnScan struct {
	// waiting is scan-local and never copied to the disk snapshot.
	waiting map[string]waitingNote
	ID      string       `json:"id"`
	At      time.Time    `json:"at"`
	Entries int          `json:"entries"`
	Partial bool         `json:"partial,omitempty"`
	Files   []returnFile `json:"files,omitempty"`
}
type returnFile struct {
	Fingerprint Fingerprint `json:"fingerprint"`
	Identity    string      `json:"identity,omitempty"`
}
type returnHistory struct {
	Scope    string                 `json:"scope"`
	Latest   returnScan             `json:"latest"`
	Baseline *returnScan            `json:"baseline,omitempty"`
	Reviewed bool                   `json:"reviewed,omitempty"`
	Waiting  map[string]waitingNote `json:"waiting,omitempty"`
}

type ReturnReview struct {
	Scan        string             `json:"scan,omitempty"`
	At          time.Time          `json:"at,omitzero"`
	Baseline    bool               `json:"baseline"`
	Reviewed    bool               `json:"reviewed"`
	Partial     bool               `json:"partial"`
	EmptyFolder bool               `json:"empty_folder"`
	Files       []ReturnReviewFile `json:"files,omitempty"`
}
type ReturnReviewFile struct {
	Key      string `json:"key"`
	Name     string `json:"name"`
	Change   string `json:"change"`
	CanWait  bool   `json:"can_wait,omitempty"`
	Reason   string `json:"waiting_for,omitempty"`
	Version  string `json:"version,omitempty"`
	AskAgain bool   `json:"ask_again,omitempty"`
}

func documentsFolder(path string) bool {
	if path == "" {
		return false
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return false
	}
	docs, err := knownfolder.Resolve(home, "documents", nil)
	return err == nil && docs == path
}

func (s *Service) returnScope(owner, id string) (ManagedRoot, string, error) {
	root, err := s.StoredManagedRoot(owner, id)
	if err != nil || !documentsFolder(root.Path) {
		return ManagedRoot{}, "", ErrReviewUnavailable
	}
	install, applies, err := s.reviewInstall(owner, id)
	if err != nil || !applies {
		return ManagedRoot{}, "", ErrReviewUnavailable
	}
	settings, err := s.requireConfigured(id)
	if err != nil {
		return ManagedRoot{}, "", err
	}
	if path, err := s.scannerFor().ResolveRoot(settings); err != nil || path != root.Path || root.Generation != settings.RootID {
		return ManagedRoot{}, "", ErrReviewUnavailable
	}
	info, err := os.Lstat(root.Path) // #nosec G304 G703 -- identity check of approved canonical root
	if err != nil || !info.IsDir() {
		return ManagedRoot{}, "", ErrReviewUnavailable
	}
	witness := shelfWitness(root.Generation, platformFileID(info))
	if proof := settings.ApprovedReference; proof != nil && proof.Witness != "" && (proof.Witness != witness || proof.RootID != root.Generation || proof.ReferenceID != root.DirectoryReferenceID) {
		return ManagedRoot{}, "", ErrReviewUnavailable
	}
	// Reapproving a physically replaced folder at the same path must also
	// start over, even on a setup path that retained its generation.
	digest, err := setupDigest([]string{"documents-return-review-v1", reviewScopeDigest(root, install), witness})
	return root, digest, err
}

func (state *ScanState) saveReturnScan(scope string, scan returnScan) {
	h := state.ReturnHistory
	if h == nil || h.Scope != scope {
		h = &returnHistory{Scope: scope}
		state.ReturnHistory = h
	}
	if h.Reviewed {
		last := h.Latest
		h.Baseline = &last
	}
	// Drop only notes contradicted by a positive identity observation or a
	// complete listing. A partial scan cannot retire an unseen note.
	seen := map[string]bool{}
	for _, f := range scan.Files {
		name := f.Fingerprint.Name
		seen[name] = true
		if n, ok := h.Waiting[name]; ok && f.Identity != "" && f.Identity != n.Identity {
			delete(h.Waiting, name)
		}
	}
	if !scan.Partial {
		for name := range h.Waiting {
			if !seen[name] {
				delete(h.Waiting, name)
			}
		}
	}
	scan.waiting = nil
	scan.ID = uuid.NewString()
	h.Latest, h.Reviewed = scan, false
}

func (h *returnHistory) view(state ScanState) ReturnReview {
	s := h.Latest
	out := ReturnReview{Scan: s.ID, At: s.At, Baseline: h.Baseline != nil, Reviewed: h.Reviewed, Partial: s.Partial, EmptyFolder: s.Entries == 0 && !s.Partial}
	before := map[string]returnFile{}
	if h.Baseline != nil {
		for _, f := range h.Baseline.Files {
			before[f.Fingerprint.Name] = f
		}
	}
	for _, f := range s.Files {
		fp := f.Fingerprint
		status := "baseline"
		if h.Baseline != nil {
			prev, ok := before[fp.Name]
			switch {
			case !ok && h.Baseline.Partial:
				status = "unknown"
			case !ok:
				status = "new"
			case f.Identity == "" || prev.Identity == "":
				status = "unknown"
			case f.Identity != prev.Identity:
				status = "new"
			case fp.Matches(prev.Fingerprint):
				status = "unchanged"
			default:
				status = "changed"
			}
		}
		row := ReturnReviewFile{Key: fp.Key(), Name: DisplayFileName(fp.Name), Change: status, CanWait: f.Identity != "" && !state.IsSkipped(fp)}
		if note, ok := h.Waiting[fp.Name]; ok && f.Identity != "" && note.Identity == f.Identity {
			row.Reason, row.Version, row.AskAgain = note.Reason, note.Version, note.FingerprintKey != row.Key
		}
		out.Files = append(out.Files, row)
	}
	return out
}

// ReadReturnReview is inert: a background read is not a visit. An older build
// has no snapshot and must not be interpreted as an empty Documents folder.
func (s *Service) ReadReturnReview(ctx context.Context, owner, id string) (ReturnReview, error) {
	_, scope, err := s.returnScope(owner, id)
	if err != nil {
		return ReturnReview{}, err
	}
	state, err := s.store.loadScanState(id, true)
	if err != nil {
		return ReturnReview{}, err
	}
	if _, again, err := s.returnScope(owner, id); err != nil || again != scope || ctx.Err() != nil {
		return ReturnReview{}, ErrReviewUnavailable
	}
	if state.ReturnHistory == nil || state.ReturnHistory.Scope != scope {
		return ReturnReview{}, nil
	}
	return state.ReturnHistory.view(state), nil
}

func (s *Service) MarkReturnReviewed(ctx context.Context, owner, id, scan string) error {
	_, err := s.store.UpdateScanState(id, func(state *ScanState) error {
		_, scope, err := s.returnScope(owner, id)
		if err != nil {
			return err
		}
		h := state.ReturnHistory
		if ctx.Err() != nil || h == nil || h.Scope != scope || scan == "" || scan != h.Latest.ID {
			return ErrReviewConflict
		}
		h.Reviewed = true
		return nil
	})
	return err
}
