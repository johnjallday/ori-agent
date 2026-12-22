package workspace

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"
)

// A move a goal run suggested: folders and files at the top of the workspace's
// work folder, each bound for a folder directly inside that same folder. The run
// moves nothing. Its ticket keeps the move, Files shows it to a person, and that
// person's press runs Files' own move (http_handlers_ticket_move.go).
//
// How deep it goes: one level. An item sits directly in the work folder, and so
// does each folder it goes into, so nothing is ever taken out of a song's folder.
// A folder that directly holds a project file, or is a project itself, is where
// "inside a song folder" begins: nothing is moved into one.

// MissionMoveMaxItems is the most items one suggested move holds, the engine's
// own bound.
const MissionMoveMaxItems = maxPlannedMoveItems

// MoveGroup is one destination and what goes into it, by name.
type MoveGroup struct {
	Into  string   `json:"into"`
	Items []string `json:"items"`
}

// MissionMove is the move in a goal run's answer. Cannot says why Ori cannot run
// it, in one sentence; such a move keeps no names.
type MissionMove struct {
	Folder string
	Groups []MoveGroup
	Cannot string
}

// moveNameKey is a name whichever way its letters are composed: a model may
// write é as one letter where the disk keeps two. Letter case still counts.
func moveNameKey(name string) string { return norm.NFC.String(name) }

// moveFolderKey is a destination as this Mac's disk compares it, in any case.
func moveFolderKey(name string) string { return strings.ToLower(moveNameKey(name)) }

// quoteMoveName quotes a model's name for a sentence: one line, bounded.
func quoteMoveName(name string) string {
	return "“" + missionOneLine(strings.ToValidUTF8(name, "�"), 80) + "”"
}

const missionMoveUnreadable = "Ori could not read which items this move is about."

// parseMissionMove reads the optional move of a task item. nil is an item
// without one. It never fails: a move Ori cannot run says why.
func parseMissionMove(raw json.RawMessage) *MissionMove {
	switch strings.TrimSpace(string(raw)) {
	case "", "null", "{}", "[]", `""`, "false":
		return nil
	}
	cannot := func(reason string) *MissionMove { return &MissionMove{Cannot: reason} }
	var body struct {
		Folder string            `json:"folder"`
		Moves  []json.RawMessage `json:"moves"`
	}
	if strictJSON(raw, &body) != nil {
		return cannot(missionMoveUnreadable)
	}
	move := &MissionMove{Folder: missionOneLine(body.Folder, missionNextMax)}
	groupOf := map[string]int{} // a destination's key → its group
	goesTo := map[string]int{}  // an item's key → its group
	for _, rawGroup := range body.Moves {
		var group MoveGroup
		if strictJSON(rawGroup, &group) != nil {
			if asksToRename(rawGroup) {
				return cannot("It would give an item a new name, and Ori moves things without renaming them.")
			}
			return cannot(missionMoveUnreadable)
		}
		if len(group.Items) == 0 {
			continue
		}
		into, reason := moveTopName(group.Into)
		if reason != "" {
			return cannot(reason)
		}
		at, ok := groupOf[moveFolderKey(into)]
		if !ok {
			at = len(move.Groups)
			groupOf[moveFolderKey(into)] = at
			move.Groups = append(move.Groups, MoveGroup{Into: into})
		} else if before := move.Groups[at].Into; moveNameKey(before) != moveNameKey(into) {
			return cannot("It names both " + quoteMoveName(before) + " and " + quoteMoveName(into) + ", which a Mac keeps as one folder.")
		}
		for _, item := range group.Items {
			name, reason := moveTopName(item)
			if reason != "" {
				return cannot(reason)
			}
			if before, ok := goesTo[moveNameKey(name)]; ok {
				if before == at {
					continue // named twice for the same folder
				}
				return cannot("It sends " + quoteMoveName(name) + " to two folders.")
			}
			goesTo[moveNameKey(name)] = at
			move.Groups[at].Items = append(move.Groups[at].Items, name)
		}
	}
	switch {
	case len(goesTo) == 0:
		return cannot(missionMoveUnreadable)
	case len(goesTo) > MissionMoveMaxItems:
		return cannot(fmt.Sprintf("It names %d items, and one move holds at most %d.", len(goesTo), MissionMoveMaxItems))
	}
	for _, group := range move.Groups {
		for _, name := range group.Items {
			if _, ok := groupOf[moveFolderKey(name)]; ok {
				return cannot("It would move " + quoteMoveName(name) + " and also move things into it.")
			}
		}
	}
	return move
}

func strictJSON(raw json.RawMessage, into any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	return d.Decode(into)
}

// asksToRename reports a group, or an item in one, that pairs an old name with a
// new one.
func asksToRename(raw json.RawMessage) bool {
	renames := func(raw json.RawMessage) bool {
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil {
			return false
		}
		for _, key := range []string{"to", "as", "rename", "rename_to", "new_name"} {
			if _, ok := fields[key]; ok {
				return true
			}
		}
		return false
	}
	var group struct {
		Items []json.RawMessage `json:"items"`
	}
	if renames(raw) {
		return true
	}
	if json.Unmarshal(raw, &group) != nil {
		return false
	}
	for _, item := range group.Items {
		if renames(item) {
			return true
		}
	}
	return false
}

// moveTopName reads one name in an answer as a contained path directly inside
// the work folder, or says in a sentence why it is not one.
func moveTopName(raw string) (name, reason string) {
	name = strings.TrimSuffix(raw, "/")
	clean, err := ContainedRelativePath(name)
	switch {
	case strings.TrimSpace(raw) == "":
		return "", missionMoveUnreadable
	case errors.Is(err, ErrSourceOutside):
		return "", quoteMoveName(raw) + " is outside the work folder, and Ori moves things only inside it."
	case err != nil:
		return "", quoteMoveName(raw) + " is hidden or one of Ori’s own, and Ori leaves those where they are."
	case clean != name:
		return "", quoteMoveName(raw) + " is not a name Ori can match exactly."
	case strings.Contains(clean, "/"):
		return "", quoteMoveName(raw) + " is not directly inside the work folder, and Ori moves things only between its top level and the folders there."
	}
	return clean, ""
}

// TicketMoveContextKey holds a suggested ticket's move on Task.Context. It is
// also the ticket's mark: a ticket with it is a move ticket, whether or not Ori
// can run the move, whatever its title says.
const TicketMoveContextKey = "goal_move"

// TicketMove is a ticket's stored move. It holds names inside the work folder
// and Ori's ids for that folder, never a path to it.
type TicketMove struct {
	Folder WorkFolder  `json:"folder"`
	Groups []MoveGroup `json:"moves,omitempty"`
	// Cannot is why Ori cannot run it, decided when the ticket was stored.
	Cannot string `json:"cannot,omitempty"`
	// Done is the move that ran and stands. Undone is the last one Undo took
	// back. Together they make settling a move and returning it safe to repeat.
	Done   *TicketMoveDone `json:"done,omitempty"`
	Undone string          `json:"undone,omitempty"`
}

// TicketMoveDone is what a press on Move did, and the ticket as it was before.
type TicketMoveDone struct {
	MoveID   string      `json:"move_id"`
	Text     string      `json:"text"`
	At       time.Time   `json:"at"`
	From     TicketState `json:"from,omitempty"`
	Rank     int64       `json:"rank,omitempty"`
	Awaiting bool        `json:"awaiting,omitempty"`
}

// NewTicketMove binds a suggested move to one of the workspace's work folders.
func NewTicketMove(move *MissionMove, folders []WorkFolder) *TicketMove {
	if move == nil {
		return nil
	}
	folder, ok := pickWorkFolder(folders, move.Folder)
	stored := &TicketMove{Folder: folder, Groups: move.Groups, Cannot: move.Cannot}
	if stored.Cannot == "" && !ok {
		switch {
		case len(folders) == 0:
			stored.Cannot = "This workspace has no work folder of its own that Files can open."
		case move.Folder == "":
			stored.Cannot = "It does not say which of this workspace’s work folders it is about."
		default:
			stored.Cannot = quoteMoveName(move.Folder) + " is not a work folder of this workspace."
		}
	}
	if stored.Cannot != "" {
		stored.Groups = nil
	}
	return stored
}

// Context is the move as Task.Context keeps it.
func (m *TicketMove) Context() map[string]any {
	plain := map[string]any{}
	if raw, err := json.Marshal(m); err == nil {
		_ = json.Unmarshal(raw, &plain)
	}
	return plain
}

// IsMoveTicket reports whether task came with a move.
func IsMoveTicket(task *Task) bool {
	if task == nil || task.SourceType != TicketSourceGoalSuggestion {
		return false
	}
	_, ok := task.Context[TicketMoveContextKey]
	return ok
}

// ticketMoveOf is the ticket's stored move, or nil when it is not a move ticket.
// A stored move Ori cannot read is one it cannot run.
func ticketMoveOf(task *Task) *TicketMove {
	if !IsMoveTicket(task) {
		return nil
	}
	var move TicketMove
	raw, err := json.Marshal(task.Context[TicketMoveContextKey])
	if err != nil || json.Unmarshal(raw, &move) != nil || move.Cannot == "" && len(move.Groups) == 0 {
		return &TicketMove{Cannot: missionMoveUnreadable}
	}
	return &move
}

// setTicketMove writes on a fresh map: a stored task's maps may be shared with
// copies handed out earlier.
func setTicketMove(task *Task, move *TicketMove) {
	task.Context = maps.Clone(task.Context)
	task.Context[TicketMoveContextKey] = move.Context()
}

// noAgentRuns is why no agent is ever started on this ticket, or nil. A person
// settles Ori's backup check, and a move runs only from its review.
func noAgentRuns(task *Task) error {
	switch {
	case IsBackupCheck(task):
		return backupCheckNotRunnable{}
	case IsMoveTicket(task):
		return moveTicketNotRunnable{}
	}
	return nil
}

// moveTicketNotRunnable keeps every start path off a move ticket, as
// backupCheckNotRunnable does for the check.
type moveTicketNotRunnable struct{}

func (moveTicketNotRunnable) Error() string {
	return "no agent runs a ticket that moves things: you review its move in Files"
}
func (moveTicketNotRunnable) Is(target error) bool { return target == ErrBacklogTaskNotRunnable }
