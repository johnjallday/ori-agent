package workspace

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
)

// Stored only in the machine-local Files journal. Membership follows the
// original item through edits and renames, never a replacement at its path.
type deskMember struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}
type deskGroup struct {
	ID       string       `json:"id"`
	Title    string       `json:"title"`
	Members  []deskMember `json:"members"`
	Finished bool         `json:"finished,omitempty"`
}
type deskEvent struct {
	Outcomes []LinkedMoveOutcome `json:"outcomes,omitempty"`
	At       time.Time           `json:"at"`
	Text     string              `json:"text"`
}
type deskBoard struct {
	Shortcuts []deskShortcut `json:"shortcuts,omitempty"`
	Workspace string         `json:"workspace"`
	Link      string         `json:"link"`
	Revision  uint64         `json:"revision"`
	Visited   time.Time      `json:"visited"`
	Groups    []deskGroup    `json:"groups,omitempty"`
	Dismissed []string       `json:"dismissed,omitempty"`
	Events    []deskEvent    `json:"events,omitempty"`
}

// Never serialize membership witnesses or an action token into a saved group.
type deskGroupView struct {
	ID       string   `json:"id"`
	Title    string   `json:"title"`
	Finished bool     `json:"finished"`
	Missing  []string `json:"missing,omitempty"`
}

func deskHash(values ...any) string {
	b, _ := json.Marshal(values)
	return fmt.Sprintf("%x", sha256.Sum256(b))
}

func (h *HTTPHandler) desktopOwner(ctx context.Context, id string) string {
	if h.downloadOwner == nil {
		return ""
	}
	user, err := h.downloadOwner(ctx)
	if err != nil || user == "" {
		return ""
	}
	ws, err := h.store.Get(id)
	if err != nil || ws == nil || ws.ID != id || ws.Status != StatusActive {
		return ""
	}
	if ws.OwnerUserID == user || ws.OwnerUserID == "" && user == "local" {
		return user
	}
	return ""
}

// DesktopReturn replaces a historical suggestion after an actual visit, not
// on a station read. It never lists the folder or starts the manager.
func (h *HTTPHandler) DesktopReturn(ctx context.Context, id, link string) string {
	owner := h.desktopOwner(ctx, id)
	ref, witness, err := h.desktopSource(id, link)
	if owner == "" || err != nil {
		return "Check the Desktop link in Files."
	}
	doc, err := h.linkedMoves.desktopJournal()
	if err != nil {
		return "Saved choices are unavailable."
	}
	b := doc.Desks[deskScope(owner, ref, witness)]
	if b.Visited.IsZero() && b.Revision == 0 {
		return ""
	}
	for _, g := range b.Groups {
		if !g.Finished {
			return "Pick up “" + g.Title + "” in your Workbench."
		}
	}
	if len(b.Groups) > 0 {
		return "You have finished work to review."
	}
	return "Welcome back to your Workbench."
}

func (s *LinkedMoveStore) desktopJournal() (linkedMovesDocument, error) {
	if s == nil {
		return linkedMovesDocument{}, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.load()
}

func deskScope(owner string, ref DirectoryReference, witness string) string {
	return deskHash(owner, ref.WorkspaceID, ref.ID, ref.CreatedAt.UnixNano(), ref.Path, witness)
}

func (h *HTTPHandler) loadBoard(ctx context.Context, v *desktopView, doc linkedMovesDocument, ref DirectoryReference, witness string) map[string]deskGroup {
	v.scope = deskScope(v.owner, ref, witness)
	v.board = doc.Desks[v.scope]
	v.board.Workspace, v.board.Link = ref.WorkspaceID, ref.ID
	v.History = v.board.Events
	if !v.board.Visited.IsZero() {
		v.LastVisit = v.board.Visited.Format(time.RFC3339Nano)
	}
	groups := map[string]deskGroup{}
	for _, g := range v.board.Groups {
		for _, m := range g.Members {
			groups[m.Key] = g
		}
	}
	// Protect active work through another live link too, without sharing
	// names or decisions. A detached or re-created link has no authority.
	for scope, b := range doc.Desks {
		if scope == v.scope || len(b.Groups) == 0 {
			continue
		}
		other, err := h.linkedFileSource(b.Workspace, b.Link)
		if err != nil || other.Path != ref.Path || deskScope(v.owner, other, witness) != scope || h.desktopOwner(ctx, b.Workspace) != v.owner {
			continue
		}
		for _, g := range b.Groups {
			if !g.Finished {
				for _, m := range g.Members {
					if own, ok := groups[m.Key]; !ok || own.Finished {
						groups[m.Key] = deskGroup{ID: "protected"}
					}
				}
			}
		}
	}
	return groups
}

func (h *HTTPHandler) projectDesk(v *desktopView, ref DirectoryReference, witness string, expires int64) {
	available := map[string]bool{}
	var files []DirectoryEntry
	var evidence []string
	for _, row := range v.Rows {
		if row.Folder != nil || row.Selection == "" {
			continue
		}
		available[row.keepKey] = true
		if row.WorkID == "" && !row.Kept {
			files = append(files, row.entry)
		}
	}
	for _, g := range v.board.Groups {
		group := deskGroupView{ID: g.ID, Title: g.Title, Finished: g.Finished}
		for _, m := range g.Members {
			if !available[m.Key] {
				group.Missing = append(group.Missing, m.Name)
			}
		}
		v.Work = append(v.Work, group)
	}
	v.Insight = SuggestDesktop(files, time.Now())
	for _, row := range v.Rows {
		if slices.Contains(v.Insight.Members, row.Name) {
			// Moving out and undoing changes ctime, not the name/date evidence.
			// Keep the complete version in the independent action proof.
			evidence = append(evidence, deskHash(row.Name, row.keepKey, row.entry.Version.Modified, row.entry.Version.Bytes))
		}
	}
	if len(evidence) > 0 {
		slices.Sort(evidence)
		v.evidence = deskHash(evidence)
		if slices.Contains(v.board.Dismissed, v.evidence) {
			v.Insight = DesktopInsight{}
		}
	}
	if h.linkedDesktop && h.linkedMoves != nil {
		v.Visit = h.signLinked(ref, witness, v.scope, "desktop-visit", v.board.Visited, expires)
		v.Revision = h.signLinked(ref, witness, "", "desktop-board", []any{v.scope, v.board.Revision, v.evidence, v.Work, v.Preference, v.Preference.target.FileHash}, expires)
	}
}

// Acknowledge the visible snapshot without walking Desktop again. Replaying
// an old acknowledgment cannot move the previous-visit boundary forward.
func (h *HTTPHandler) visitDesk(ctx context.Context, ref DirectoryReference, witness, proof string, expires int64) error {
	owner := h.desktopOwner(ctx, ref.WorkspaceID)
	fresh, id, err := h.desktopSource(ref.WorkspaceID, ref.ID)
	if err != nil || owner == "" || fresh != ref || id != witness || time.Now().Unix() >= expires || ctx.Err() != nil {
		return ErrSourceChanged
	}
	scope := deskScope(owner, ref, witness)
	s := h.linkedMoves
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return err
	}
	b := doc.Desks[scope]
	want := h.signLinked(ref, witness, scope, "desktop-visit", b.Visited, expires)
	if want == "" || !hmac.Equal([]byte(proof), []byte(want)) {
		return ErrSourceChanged
	}
	if doc.Desks == nil {
		doc.Desks = map[string]deskBoard{}
	}
	b.Workspace, b.Link, b.Visited = ref.WorkspaceID, ref.ID, time.Now().UTC()
	doc.Desks[scope] = b
	return s.save(doc)
}

func (b *deskBoard) remember(text string) {
	b.Revision++
	b.Events = append([]deskEvent{{At: time.Now().UTC(), Text: text}}, b.Events...)
	if len(b.Events) > 60 {
		b.Events = b.Events[:60]
	}
}

func (s *LinkedMoveStore) recordDesk(v desktopView, message string, outcomes []LinkedMoveOutcome) error {
	return s.updateDesk(v, func(b *deskBoard) error {
		b.remember(message)
		b.Events[0].Outcomes = outcomes
		return nil
	})
}

func (s *LinkedMoveStore) updateDesk(v desktopView, change func(*deskBoard) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return err
	}
	if doc.Desks == nil {
		doc.Desks = map[string]deskBoard{}
	}
	b := doc.Desks[v.scope]
	b.Workspace, b.Link = v.board.Workspace, v.board.Link
	if b.Revision != v.board.Revision {
		return ErrSourceChanged
	}
	if err := change(&b); err != nil {
		return err
	}
	doc.Desks[v.scope] = b
	return s.save(doc)
}

func (h *HTTPHandler) deskChoice(ref DirectoryReference, v desktopView, q desktopRequest, rows []desktopRow) (string, error) {
	if v.Revision == "" || !hmac.Equal([]byte(q.Revision), []byte(v.Revision)) {
		return "", errDesktopChanged
	}
	if q.Action == "preference" || q.Action == "forget" {
		return h.saveDeskPreference(ref.WorkspaceID, v, q.Days)
	}
	if q.Action == "reminder" {
		return h.deskReminder(ref, v, rows)
	}
	message := "Choice saved. No files moved."
	err := h.linkedMoves.updateDesk(v, func(b *deskBoard) error {
		i := slices.IndexFunc(b.Groups, func(g deskGroup) bool { return g.ID == q.WorkID })
		switch q.Action {
		case "dismiss":
			if len(v.Insight.Members) == 0 {
				return ErrSourceChanged
			}
			b.remember("Left “" + v.Insight.Name + "” separate")
		case "group":
			name := strings.TrimSpace(q.Title)
			if name == "" || len([]rune(name)) > 80 || strings.IndexFunc(name, unicode.IsControl) >= 0 || len(rows) == 0 || (q.WorkID != "" && i < 0) {
				return ErrSourceChanged
			}
			g := deskGroup{ID: uuid.NewString(), Title: name}
			for _, row := range rows {
				if row.Folder != nil || row.Kept || (row.WorkID != "" && row.WorkID != q.WorkID) {
					return ErrSourceChanged
				}
				g.Members = append(g.Members, deskMember{Key: row.keepKey, Name: row.Name})
			}
			if i >= 0 {
				g.ID, g.Finished = b.Groups[i].ID, b.Groups[i].Finished
				b.Groups[i] = g
			} else {
				b.Groups = append(b.Groups, g)
			}
			b.remember(fmt.Sprintf("Saved “%s” · %d files", name, len(rows)))
			if !slices.ContainsFunc(rows, func(r desktopRow) bool { return slices.Contains(v.Insight.Members, r.Name) }) {
				return nil
			}
		case "unlink":
			idx := slices.IndexFunc(b.Shortcuts, func(link deskShortcut) bool { return link.ID == q.WorkID })
			if idx < 0 {
				return ErrSourceChanged
			}
			b.Shortcuts = slices.Delete(b.Shortcuts, idx, idx+1)
			b.remember("Removed a shortcut")
			return nil
		case "finish", "resume", "dissolve":
			if i < 0 {
				return ErrSourceChanged
			}
			g := &b.Groups[i]
			if q.Action == "dissolve" {
				b.remember("Dissolved “" + g.Title + "”")
				b.Groups = slices.Delete(b.Groups, i, i+1)
			} else {
				if g.Finished == (q.Action == "finish") {
					return ErrSourceChanged
				}
				g.Finished = q.Action == "finish"
				b.remember(map[bool]string{true: "Finished", false: "Resumed"}[g.Finished] + " “" + g.Title + "”")
			}
			return nil
		default:
			return ErrSourceChanged
		}
		b.Dismissed = append(b.Dismissed, v.evidence)
		return nil
	})
	if err != nil {
		return "", errDesktopChanged
	}
	return message, nil
}

func (h *HTTPHandler) deskReminder(ref DirectoryReference, v desktopView, rows []desktopRow) (string, error) {
	if len(rows) == 0 {
		return "", errDesktopChanged
	}
	var keys, names []string
	for _, row := range rows {
		if row.Folder != nil {
			return "", errDesktopChanged
		}
		keys = append(keys, row.keepKey)
		names = append(names, row.Name)
	}
	slices.Sort(keys)
	service := NewTicketService(h.store)
	if h.eventBus != nil {
		service.SetEventBus(h.eventBus)
	}
	ticket, created, err := service.CreateWithKey(TicketCreateInput{WorkspaceID: ref.WorkspaceID, State: TicketStateBacklog, Title: "Revisit Desktop: " + names[0], Description: strings.Join(names, "\n"), Source: TicketSourceDesktop, SourceID: deskHash(v.scope, keys), Actor: TicketActorUser, ActorID: v.owner, inboxOwner: v.owner})
	if err != nil {
		return "", errDesktopChanged
	}
	message := "Reminder saved in Tickets · " + ticket.DisplayNumber + ". Nothing moved."
	if created && h.linkedMoves.recordDesk(v, message, nil) != nil {
		message += " Decision history could not be saved."
	}
	return message, nil
}
