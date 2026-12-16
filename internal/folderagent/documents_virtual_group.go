package folderagent

import (
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// Each decision describes one suggestion. Undo marks its latest decision;
// history never grants access.
type decisionTrail []FolderDecision

type FolderDecision struct {
	CollectionID string    `json:"collection_id,omitempty"`
	Action       string    `json:"action"`
	Name         string    `json:"name,omitempty"`
	Folders      []string  `json:"folders,omitempty"`
	At           time.Time `json:"at"`
	Undone       bool      `json:"undone,omitempty"`
}

func lastDecision(history []FolderDecision) *FolderDecision {
	for i := len(history) - 1; i >= 0; i-- {
		if !history[i].Undone {
			return &history[i]
		}
	}
	return nil
}

// A manual selection and its history are committed together. Unlike a model
// suggestion, undoing its first save leaves nothing pending for review.
func (r *Record) recordGroupDecision(a EverydayLook, view DocumentsSummary, q DocumentsChoice, now time.Time) error {
	d := r.DocumentsLook
	if d.Reviews == nil {
		d.Reviews = make(map[string][]FolderDecision)
	}
	if len(d.Decisions) > 0 {
		if len(view.Suggestions) == 0 || view.Suggestions[0].Manual {
			return ErrWrongState
		}
		d.Reviews[view.Suggestions[0].ID], d.Decisions = d.Decisions, nil
	}
	key := view.Suggestion.ID
	history := decisionTrail(d.Reviews[key])
	if err := r.decideGroup(a, view, q, now, &history); err != nil {
		return err
	}
	d.Reviews[key] = history
	if view.Suggestion.Manual {
		switch {
		case q.Action == "create_collection":
			d.Created = append(d.Created, *view.Suggestion)
		case lastDecision(history) == nil:
			d.Created = slices.DeleteFunc(d.Created, func(g FolderSuggestion) bool { return g.ID == key })
			delete(d.Reviews, key)
		}
	}
	return nil
}

func (r *Record) decideGroup(a EverydayLook, view DocumentsSummary, q DocumentsChoice, now time.Time, trail *decisionTrail) error {
	if q.CollectionAction() {
		return r.decideCollection(a, view, q, now, trail)
	}
	// Older report clients cannot overwrite or undo a Library decision.
	if view.Group != nil && view.Group.CollectionID != "" {
		return ErrWrongState
	}
	if q.Action != "keep" && (len(q.Folders) != 0 || q.Name != "") {
		return ErrWrongState
	}
	if q.Action == "undo" {
		current := lastDecision(*trail)
		if current == nil {
			return ErrWrongState
		}
		current.Undone = true
		// Undo can restore an earlier group, so verify the original family too.
		view.Members = view.Suggestion.Folders
	} else if view.Group != nil && view.Group.Action != "keep" {
		return ErrWrongState
	}
	if len(view.Members) < 2 {
		return ErrWrongState
	}
	// Only the server's suggested family may be kept. Check even excluded
	// siblings: a replacement should not inherit an exception either.
	for _, name := range view.Members {
		if !r.currentDocumentsFolder(a, name) {
			return ErrWrongState
		}
	}
	decision := FolderDecision{Action: q.Action, At: now}
	switch q.Action {
	case "undo":
		return nil
	case "dismiss", "separate":
		if q.Action == "dismiss" && view.Group != nil {
			return ErrWrongState
		}
	case "keep":
		name := strings.TrimSpace(q.Name)
		if !stationFileName(name) || utf8.RuneCountInString(name) > 64 || len(q.Folders) < 2 || len(q.Folders) > len(view.Members) {
			return ErrWrongState
		}
		decision.Name = name
		for _, member := range view.Members {
			if slices.Contains(q.Folders, member) {
				decision.Folders = append(decision.Folders, member)
			}
		}
		if len(decision.Folders) != len(q.Folders) || (view.Group != nil && name == view.Group.Name && slices.Equal(decision.Folders, view.Group.Folders)) {
			return ErrWrongState
		}
	default:
		return ErrWrongState
	}
	trail.add(decision)
	return nil
}

// Bound each suggestion independently. Prefer retiring undone history so
// repeated edit/undo cycles cannot evict the live decision underneath.
func (trail *decisionTrail) add(decision FolderDecision) {
	if len(*trail) >= 20 {
		index := slices.IndexFunc(*trail, func(d FolderDecision) bool { return d.Undone })
		if index < 0 {
			index = 0
		}
		*trail = slices.Delete(*trail, index, index+1)
	}
	*trail = append(*trail, decision)
}
