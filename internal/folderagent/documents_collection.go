package folderagent

import (
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// A Library entry is a projection of one report decision, not another copy of
// the membership. In particular a pre-Library keep has no collection ID.
func (q DocumentsChoice) CollectionAction() bool {
	switch q.Action {
	case "save_collection", "convert_group", "edit_collection", "remove_collection", "undo_collection":
		return true
	}
	return false
}

func (v DocumentsSummary) SavedCollection() *FolderDecision {
	if v.Group == nil || v.Group.CollectionID == "" || v.Group.Action == "remove_collection" {
		return nil
	}
	return v.Group
}

// CollectionReview checks only top-level entries already recorded in the
// report. It lists no directory and confers no authority to open an entry.
func (s *Service) CollectionReview(owner, id, collectionID string) (DocumentsSummary, error) {
	r, a, err := s.documentsSnapshot(owner, id)
	if err != nil {
		return DocumentsSummary{}, err
	}
	view := r.documentsSummary()
	if collectionID != "" && (view.Group == nil || view.Group.CollectionID != collectionID) {
		return DocumentsSummary{}, ErrWrongState
	}
	for _, name := range view.Folders {
		if !r.currentDocumentsFolder(a, name) {
			view.Unavailable = append(view.Unavailable, name)
		}
	}
	return view, nil
}

// Called inside the same revision-checked update as legacy decisions. A
// removal is a tombstone: only explicit undo can expose the saved view again.
func (r *Record) decideCollection(a EverydayLook, view DocumentsSummary, q DocumentsChoice, now time.Time) error {
	d := r.DocumentsLook
	prior := view.Group
	next := FolderDecision{Action: q.Action, At: now}
	if q.Action != "save_collection" && q.Action != "edit_collection" && (q.Name != "" || len(q.Folders) != 0) {
		return ErrWrongState
	}
	switch q.Action {
	case "undo_collection":
		if prior == nil || prior.CollectionID == "" {
			return ErrWrongState
		}
		lastDecision(d.Decisions).Undone = true
		return nil
	case "remove_collection":
		if view.SavedCollection() == nil {
			return ErrWrongState
		}
		next.CollectionID = prior.CollectionID
		d.appendDecision(next)
		return nil
	case "convert_group":
		if prior == nil || prior.Action != "keep" {
			return ErrWrongState
		}
		q.Name, q.Folders = prior.Name, prior.Folders
	case "save_collection":
		if prior != nil || len(view.Members) < 2 {
			return ErrWrongState
		}
	case "edit_collection":
		if view.SavedCollection() == nil {
			return ErrWrongState
		}
		next.CollectionID = prior.CollectionID
	default:
		return ErrWrongState
	}
	next.Name = strings.TrimSpace(q.Name)
	if !stationFileName(next.Name) || utf8.RuneCountInString(next.Name) > 64 || len(q.Folders) < 2 || len(q.Folders) > len(view.Folders) {
		return ErrWrongState
	}
	// Use report order, reject duplicates, descendants, loose files and
	// replacements. Removing a broken link must still be possible.
	for _, name := range view.Folders {
		if slices.Contains(q.Folders, name) {
			if !r.currentDocumentsFolder(a, name) {
				return ErrWrongState
			}
			next.Folders = append(next.Folders, name)
		}
	}
	if len(next.Folders) != len(q.Folders) {
		return ErrWrongState
	}
	if next.CollectionID == "" {
		next.CollectionID = documentsRef("folder-collection-v1", d.Binding, r.TicketID, view.Revision)
	} else if next.Name == prior.Name && slices.Equal(next.Folders, prior.Folders) {
		return ErrWrongState
	}
	d.appendDecision(next)
	return nil
}
