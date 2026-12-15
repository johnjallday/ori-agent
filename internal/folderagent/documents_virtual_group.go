package folderagent

import (
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Each decision describes a complete virtual view of this report's one
// suggestion. Undo marks the latest decision; history never grants access.
type FolderDecision struct {
	Action  string    `json:"action"`
	Name    string    `json:"name,omitempty"`
	Folders []string  `json:"folders,omitempty"`
	At      time.Time `json:"at"`
	Undone  bool      `json:"undone,omitempty"`
}

func lastDecision(history []FolderDecision) *FolderDecision {
	for i := len(history) - 1; i >= 0; i-- {
		if !history[i].Undone {
			return &history[i]
		}
	}
	return nil
}

func (r *Record) decideGroup(a EverydayLook, view DocumentsSummary, q DocumentsChoice, now time.Time) error {
	if q.Action != "keep" && (len(q.Folders) != 0 || q.Name != "") {
		return ErrWrongState
	}
	d := r.DocumentsLook
	if q.Action == "undo" {
		current := lastDecision(d.Decisions)
		if current == nil {
			return ErrWrongState
		}
		current.Undone = true
		// Undo can restore an earlier group, so verify the original family too.
		view = r.documentsSummary()
	} else if view.Group != nil && view.Group.Action != "keep" {
		return ErrWrongState
	}
	if len(view.Members) < 3 {
		return ErrWrongState
	}
	// Only the server's suggested family may be kept. Check even excluded
	// siblings: a replacement should not inherit an exception either.
	for _, name := range view.Members {
		folder, ok := r.Map.Folder(name)
		chain, err := workspace.WitnessedFolderChain(a.Root, name, a.Identity)
		if err != nil || !ok || len(chain) != 1 || chain[0].Identity != folder.BranchWitness {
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
	d.Decisions = append(d.Decisions, decision)
	if len(d.Decisions) > 20 {
		d.Decisions = d.Decisions[1:]
	}
	return nil
}
