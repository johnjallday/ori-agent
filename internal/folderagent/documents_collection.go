package folderagent

import (
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/directoryid"
)

// A Library entry is a projection of one report decision, not another copy of
// the membership. In particular a pre-Library keep has no collection ID.
func (q DocumentsChoice) CollectionAction() bool {
	switch q.Action {
	case "create_collection", "save_collection", "convert_group", "edit_collection", "remove_collection", "undo_collection":
		return true
	}
	return false
}

func (out DocumentsSummary) SavedCollection() *FolderDecision {
	if out.Group == nil || out.Group.CollectionID == "" || out.Group.Action == "remove_collection" {
		return nil
	}
	return out.Group
}

// CollectionReview checks only top-level entries already recorded in the
// report. It lists no directory and confers no authority to open an entry.
func (s *Service) CollectionReview(owner, id, collectionID string) (DocumentsSummary, error) {
	r, a, err := s.documentsSnapshot(owner, id)
	if err != nil {
		return DocumentsSummary{}, err
	}
	view := r.documentsSummary()
	if collectionID != "" {
		i := slices.IndexFunc(view.Suggestions, func(g FolderSuggestion) bool {
			return g.Group != nil && g.Group.CollectionID == collectionID && g.Group.Action != "remove_collection"
		})
		if i < 0 {
			return DocumentsSummary{}, ErrWrongState
		}
		view.selectSuggestion(&view.Suggestions[i])
	}
	r.checkCollectionFolders(a, &view)
	return view, nil
}

func (r *Record) checkCollectionFolders(a EverydayLook, view *DocumentsSummary) {
	for _, name := range view.Folders {
		if !r.currentDocumentsFolder(a, name) {
			view.Unavailable = append(view.Unavailable, name)
		}
	}
}

// CollectionLocation is only a navigation hint. Files must match its own live
// listing stamp before selecting a row. No lookup by name if the stamp differs.
type CollectionLocation struct {
	Name  string `json:"name"`
	Link  string `json:"link"`
	Stamp string `json:"stamp"`
}

func (s *Service) LocateCollectionFolder(owner, id, revision, name string) (CollectionLocation, error) {
	return s.LocateSuggestionFolder(owner, id, revision, "", name)
}

func (s *Service) LocateSuggestionFolder(owner, id, revision, suggestionID, name string) (CollectionLocation, error) {
	r, a, err := s.documentsSnapshot(owner, id)
	if err != nil {
		return CollectionLocation{}, err
	}
	v := r.documentsSummary()
	if !v.target(suggestionID) {
		return CollectionLocation{}, ErrWrongState
	}
	saved := v.SavedCollection()
	if v.Revision != revision || saved == nil || !slices.Contains(saved.Folders, name) || !r.currentDocumentsFolder(a, name) {
		return CollectionLocation{}, ErrWrongState
	}
	folder, _ := r.Map.Folder(name)
	stamp := directoryid.ListingStamp(id, a.Reference, name, a.Identity, folder.BranchWitness)
	if stamp == "" {
		return CollectionLocation{}, ErrWrongState
	}
	return CollectionLocation{Name: name, Link: a.Reference, Stamp: stamp}, nil
}

// An exact pending set is already a saveable suggestion. Otherwise give the
// owner's selection its own trail: never overwrite a dismissal, an older kept
// group, or a saved collection whose membership has since been edited.
func (out *DocumentsSummary) selectCreation(q DocumentsChoice) bool {
	if q.SuggestionID != "" || len(q.Folders) < 2 || len(q.Folders) > len(out.Ungrouped) {
		return false
	}
	folders := slices.Clone(q.Folders)
	slices.Sort(folders)
	for i, name := range folders {
		if out.UngroupedStatus[name] == "" || i > 0 && name == folders[i-1] {
			return false
		}
	}
	for i := range out.Suggestions {
		g := &out.Suggestions[i]
		if g.Group == nil && slices.Equal(g.Folders, folders) {
			out.selectSuggestion(g)
			return true
		}
	}
	out.selectSuggestion(&FolderSuggestion{
		ID: documentsRef("documents-selection-v1", out.Revision), Manual: true,
		Name: strings.TrimSpace(q.Name), Folders: folders, Reason: "You chose these folders in Ungrouped.",
	})
	return true
}

// Called inside the same revision-checked update as legacy decisions. A
// removal is a tombstone: only explicit undo can expose the saved view again.
func (r *Record) decideCollection(a EverydayLook, view DocumentsSummary, q DocumentsChoice, now time.Time, trail *decisionTrail) error {
	if q.Action == "create_collection" {
		q.Action = "save_collection"
	}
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
		lastDecision(*trail).Undone = true
		return nil
	case "remove_collection":
		if view.SavedCollection() == nil {
			return ErrWrongState
		}
		next.CollectionID = prior.CollectionID
		trail.add(next)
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
	selected := make(map[string]bool, len(q.Folders))
	for _, name := range q.Folders {
		selected[name] = true
	}
	for _, name := range view.Folders {
		if !selected[name] {
			continue
		}
		if !r.currentDocumentsFolder(a, name) {
			return ErrWrongState
		}
		next.Folders = append(next.Folders, name)
	}
	if len(next.Folders) != len(q.Folders) {
		return ErrWrongState
	}
	if next.CollectionID == "" {
		next.CollectionID = documentsRef("folder-collection-v1", d.Binding, r.TicketID, view.Suggestion.ID, view.Revision)
	} else if next.Name == prior.Name && slices.Equal(next.Folders, prior.Folders) {
		return ErrWrongState
	}
	trail.add(next)
	return nil
}
