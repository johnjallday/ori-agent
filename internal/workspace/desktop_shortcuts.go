package workspace

import (
	"crypto/hmac"
	"net/http"
	"slices"
	"time"

	"github.com/google/uuid"
)

// A shortcut points FROM the workbench. No file, directory reference, path,
// permission or attachment is added to its destination.
type deskDestination struct {
	Workspace  string `json:"workspace"`
	Ticket     string `json:"ticket,omitempty"`
	Label      string `json:"label"`
	Slug       string `json:"slug"`
	Generation string `json:"generation"`
}
type deskShortcut struct {
	ID      string          `json:"id"`
	Target  deskDestination `json:"target"`
	Members []deskMember    `json:"members"`
}
type deskShortcutView struct {
	ID      string           `json:"id"`
	Target  *deskDestination `json:"target,omitempty"`
	Names   []string         `json:"names"`
	Missing int              `json:"missing"`
}

func (h *HTTPHandler) deskTarget(owner, source, id, ticket string) (deskDestination, bool) {
	var no deskDestination
	if owner == "" || id == "" || (ticket != "") != (id == source) {
		return no, false
	}
	ws, err := h.folderWorkspaceResolver.GetFolderWorkspace(id)
	if err != nil || !InboxReviewDestination(ws, owner) || ws.ID != id {
		return no, false
	}
	target := deskDestination{Workspace: id, Label: ws.Name, Slug: ws.FolderSlug, Generation: deskHash(id, ws.CreatedAt)}
	if ticket != "" {
		t, err := NewTicketService(h.store).Get(id, ticket)
		if err != nil || t.OwningWorkspaceID != id || t.ID != ticket || t.State.Terminal() {
			return no, false
		}
		target.Ticket = ticket
		target.Label = t.DisplayNumber + " · " + t.Title
		target.Generation = deskHash(target.Generation, ticket, t.CreatedAt)
	}
	return target, true
}

// Only an explicit Link opens the picker. Offer open tickets here, or a
// different active workspace owned by the same user, never a path picker.
func (h *HTTPHandler) DesktopDestinations(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !h.linkedDesktop || !localProposalRead(r) || r.URL.RawQuery != "" {
		writeMoveRefusal(w, errDesktopChanged)
		return
	}
	ref, _, err := h.desktopSource(r.PathValue("workspaceID"), r.PathValue("dirId"))
	owner := h.desktopOwner(r.Context(), ref.WorkspaceID)
	if err != nil || owner == "" {
		writeMoveRefusal(w, errDesktopChanged)
		return
	}
	var targets []deskDestination
	add := func(id, ticket string) {
		if d, ok := h.deskTarget(owner, ref.WorkspaceID, id, ticket); ok {
			targets = append(targets, d)
		}
	}
	tickets, err := NewTicketService(h.store).List(TicketQuery{WorkspaceID: ref.WorkspaceID})
	if err != nil {
		writeMoveRefusal(w, errDesktopChanged)
		return
	}
	for _, t := range tickets {
		if !t.State.Terminal() {
			add(ref.WorkspaceID, t.ID)
		}
	}
	list, err := ListActiveSummaries(h.store)
	if err != nil {
		writeMoveRefusal(w, errDesktopChanged)
		return
	}
	for _, ws := range list {
		if ws.ID != ref.WorkspaceID {
			add(ws.ID, "")
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"targets": targets})
}

func (h *HTTPHandler) deskShortcuts(v *desktopView, ref DirectoryReference) {
	names := map[string]string{}
	for _, row := range v.Rows {
		if row.Selection != "" {
			names[row.keepKey] = row.Name
		}
	}
	for _, link := range v.board.Shortcuts {
		shown := deskShortcutView{ID: link.ID}
		for _, m := range link.Members {
			if name := names[m.Key]; name != "" {
				shown.Names = append(shown.Names, name)
			} else {
				shown.Missing++
			}
		}
		if target, ok := h.deskTarget(v.owner, ref.WorkspaceID, link.Target.Workspace, link.Target.Ticket); ok && target.Generation == link.Target.Generation && len(shown.Names) > 0 {
			shown.Target = &target
		}
		v.Shortcuts = append(v.Shortcuts, shown)
	}
}

func (h *HTTPHandler) deskLink(ref DirectoryReference, witness string, v desktopView, q desktopRequest, rows []desktopRow, expires int64) (any, error) {
	target, ok := h.deskTarget(v.owner, ref.WorkspaceID, q.Link.Workspace, q.Link.Ticket)
	if !ok || target != *q.Link || !hmac.Equal([]byte(v.Revision), []byte(q.Revision)) {
		return nil, errDesktopChanged
	}
	link := deskShortcut{ID: uuid.NewString(), Target: target}
	for _, r := range rows {
		if r.Folder != nil || (!r.Capture && (r.WorkID == "" || r.active)) {
			return nil, errDesktopChanged
		}
		link.Members = append(link.Members, deskMember{Key: r.keepKey, Name: r.Name})
	}
	approval := h.signLinked(ref, witness, "", "desktop-shortcut", []any{q.Revision, q.Items, target}, expires)
	if approval == "" {
		return nil, errDesktopChanged
	}
	if q.Approval == "" {
		return map[string]string{"approval": approval}, nil
	}
	if !hmac.Equal([]byte(approval), []byte(q.Approval)) || time.Now().Unix() >= expires {
		return nil, errDesktopChanged
	}
	err := h.linkedMoves.updateDesk(v, func(b *deskBoard) error {
		for _, old := range b.Shortcuts {
			if old.Target.Generation != target.Generation {
				continue
			}
			for _, m := range link.Members {
				if slices.ContainsFunc(old.Members, func(prior deskMember) bool { return prior.Key == m.Key }) {
					return ErrSourceChanged
				}
			}
		}
		b.Shortcuts = append(b.Shortcuts, link)
		b.remember("Linked " + itemCount(len(rows)) + " to “" + target.Label + "”")
		return nil
	})
	if err != nil {
		return nil, errDesktopChanged
	}
	return map[string]string{"message": "Shortcut saved. No files moved or shared."}, nil
}
