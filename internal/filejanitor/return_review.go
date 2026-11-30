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
	Scope    string      `json:"scope"`
	Latest   returnScan  `json:"latest"`
	Baseline *returnScan `json:"baseline,omitempty"`
	Reviewed bool        `json:"reviewed,omitempty"`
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
	Key    string `json:"key"`
	Name   string `json:"name"`
	Change string `json:"change"`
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
	return root, reviewScopeDigest(root, install), nil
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
	scan.ID = uuid.NewString()
	h.Latest, h.Reviewed = scan, false
}

func (h *returnHistory) view() ReturnReview {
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
		out.Files = append(out.Files, ReturnReviewFile{Key: fp.Key(), Name: DisplayFileName(fp.Name), Change: status})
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
	return state.ReturnHistory.view(), nil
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
