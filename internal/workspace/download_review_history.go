package workspace

import "slices"

// Stored in Ori's private move document, alongside (not inside) the replaceable
// Undo record. Its key inherits the record's exact workspace, link, creation,
// path and root binding. No name, path or contents per reviewed file here:
// the names Suggest folders remembers are a separate list in the same
// document (folder_learning.go), which the person can see and forget.
const maxReviewedFiles = 2048

type reviewedFile struct {
	Identity string `json:"identity"`
	Move     string `json:"move"`
}
type downloadHistory struct {
	Moves int            `json:"moves"`
	Files []reviewedFile `json:"files,omitempty"`
}

func (history *downloadHistory) remember(record LinkedMoveRecord) {
	seen := make(map[string]bool, len(record.reviewedIDs))
	for _, id := range record.reviewedIDs {
		seen[id] = true
	}
	history.Files = slices.DeleteFunc(history.Files, func(f reviewedFile) bool { return seen[f.Identity] })
	// Only originals that stayed are reviewed loose files. A moved original
	// manually brought back before the next listing is a fresh arrival.
	for _, outcome := range record.Answer.Outcomes {
		id := record.reviewedIDs[outcome.Path]
		if outcome.Result == "stayed" && seen[id] && id != "" {
			history.Files = append(history.Files, reviewedFile{id, record.ID})
			delete(seen, id)
		}
	}
	if extra := len(history.Files) - maxReviewedFiles; extra > 0 {
		history.Files = history.Files[extra:]
	}
	history.Moves++
}

// reviewSnapshot is called under the link's move lock with the current Files
// listing. Prune only on a complete read: a truncated listing cannot prove a
// reviewed original has disappeared. One rewrite, and only if anything went.
func (s *LinkedMoveStore) reviewSnapshot(ref DirectoryReference, listing DirectoryListing) (map[string]bool, bool, LinkedMoveRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return nil, false, LinkedMoveRecord{}, err
	}
	key := linkedMoveKey(ref.WorkspaceID, ref.ID)
	r := doc.Records[key]
	if !r.matches(ref) || r.RootIdentity != listing.rootIdentity {
		return nil, false, LinkedMoveRecord{}, nil
	}
	history := doc.Reviews[key]
	if history.Moves == 0 {
		return nil, false, r, nil
	}
	present := map[string]bool{}
	complete := !listing.Truncated && !listing.Incomplete
	for _, entry := range listing.Entries {
		if entry.Kind == "file" && entry.Version.Identity == "" {
			complete = false
		}
		present[entry.downloadID] = true
	}
	if complete {
		before := len(history.Files)
		history.Files = slices.DeleteFunc(history.Files, func(f reviewedFile) bool { return !present[f.Identity] })
		if len(history.Files) != before {
			doc.Reviews[key] = history
			err = s.save(doc)
		}
	}
	seen := make(map[string]bool, len(history.Files))
	for _, f := range history.Files {
		seen[f.Identity] = true
	}
	return seen, true, r, err
}

type downloadResult struct {
	Moved int             `json:"moved"`
	Left  int             `json:"left"`
	Into  string          `json:"into,omitempty"`
	Undo  *LinkedMoveLine `json:"undo,omitempty"`
}

func (h *HTTPHandler) downloadResult(ref DirectoryReference, r LinkedMoveRecord) *downloadResult {
	if !r.Review || r.Answer.MoveID == "" || r.UndoClaimedAt != nil {
		return nil
	}
	result := &downloadResult{Moved: r.Answer.Moved, Left: r.Answer.Total - r.Answer.Moved, Undo: r.Line()}
	if r.Into != nil {
		result.Into = r.Into.Label
		if result.Undo != nil {
			dest, why, _ := h.openUndoInto(ref, r.RootIdentity, r)
			if why != "" {
				return nil
			}
			_ = dest.root.Close()
		}
	}
	return result
}
