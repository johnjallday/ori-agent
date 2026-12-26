package workspace

import (
	"crypto/hmac"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"time"
)

func (s *LinkedMoveStore) keepDesktop(v desktopView, rows []desktopRow, keep bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.load()
	if err != nil {
		return err
	}
	if doc.DesktopKeeps == nil {
		doc.DesktopKeeps = map[string]bool{}
	}
	for _, row := range rows {
		if row.keepKey == "" || doc.DesktopKeeps[row.pinKey] == keep {
			return ErrSourceChanged
		}
		if keep {
			doc.DesktopKeeps[row.pinKey] = true
		} else {
			delete(doc.DesktopKeeps, row.pinKey)
		}
	}
	if doc.Desks == nil {
		doc.Desks = map[string]deskBoard{}
	}
	b := doc.Desks[v.scope]
	if b.Revision != v.board.Revision {
		return ErrSourceChanged
	}
	b.Workspace, b.Link = v.board.Workspace, v.board.Link
	b.remember(map[bool]string{true: "Kept visible · ", false: "Stopped keeping · "}[keep] + itemCount(len(rows)))
	doc.Desks[v.scope] = b
	return s.save(doc)
}

type desktopRequest struct {
	Manager  *ManagerAssignment   `json:"manager,omitempty"`
	Minutes  int                  `json:"minutes,omitempty"`
	Style    string               `json:"style,omitempty"`
	Link     *deskDestination     `json:"link,omitempty"`
	Revision string               `json:"revision,omitempty"`
	WorkID   string               `json:"work_id,omitempty"`
	Title    string               `json:"title,omitempty"`
	Action   string               `json:"action"`
	Items    []linkedMoveBodyItem `json:"items"`
	Place    *desktopPlace        `json:"place,omitempty"`
	Approval string               `json:"approval,omitempty"`
	Target   DesktopTarget        `json:"target,omitempty"`
}

var errDesktopChanged = refuse(http.StatusConflict, "Desktop or your selection changed. Check the list again.")

// A choice about the Desktop is not a selection from it, so its refusal says
// what happened to the choice.
func (req desktopRequest) changed() error {
	if req.Action == "preference" {
		return errDesktopChoice
	}
	return errDesktopChanged
}

// A single bounded listing issues one expiry. Rebuild the signed choices from
// live metadata; never use an item path from the request to open a file.
func desktopSelection(view desktopView, req desktopRequest) ([]desktopRow, error) {
	available := make(map[string]desktopRow, len(view.Rows))
	for _, row := range view.Rows {
		available[row.Name] = row
	}
	var selected []desktopRow
	for _, item := range req.Items {
		row := available[item.Path]
		if row.Selection == "" || (req.Action != "reminder" && req.Action != "link" && row.Kept != (req.Action == "unkeep")) || !hmac.Equal([]byte(row.Selection), []byte(item.Selection)) {
			return nil, errDesktopChanged
		}
		switch req.Action {
		case "move", "trash":
			// Listing a loose file for grouping is not cleanup eligibility: the
			// group comes from desktopPreference.suggest. A folder or a recent
			// screenshot can also be picked by hand, as before.
			finishedMove := row.WorkID != "" && req.Action == "move"
			if row.active || (row.Group == "" && !row.Capture && !finishedMove) {
				return nil, errDesktopChanged
			}
		case "keep":
			if row.WorkID != "" {
				return nil, errDesktopChanged
			}
		}
		if row.Folder != nil && (len(req.Items) != 1 || (req.Action == "trash" && !row.Folder.Empty)) {
			return nil, errDesktopChanged
		}
		selected = append(selected, row)
		delete(available, item.Path)
	}
	return selected, nil
}

func (h *HTTPHandler) DesktopAction(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !ExactLocalOrigin(r) || !h.linkedDesktop || h.linkedMoves == nil {
		writeMoveRefusal(w, refuse(http.StatusForbidden, "Review Desktop on the local Mac."))
		return
	}
	var req desktopRequest
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	d.DisallowUnknownFields()
	if err != nil || kind != "application/json" || r.URL.RawQuery != "" || d.Decode(&req) != nil || d.Decode(new(any)) != io.EOF || len(req.Items) > maxLinkedMoveItems || !req.valid() {
		writeMoveRefusal(w, refuse(http.StatusBadRequest, "Choose up to 200 items from Desktop."))
		return
	}
	if req.Manager != nil && (req.Action != "keep" || len(req.Items) != 1 || !h.stillAssigned(r, req.Manager, "pin")) {
		writeMoveRefusal(w, errDesktopChanged)
		return
	}
	proof := req.Revision
	if proof == "" {
		proof = req.Items[0].Selection
	}
	expires, valid := linkedExpiry(proof, time.Now())
	ref, id, err := h.desktopSource(r.PathValue("workspaceID"), r.PathValue("dirId"))
	if err != nil || !valid {
		writeMoveRefusal(w, req.changed())
		return
	}
	into := ""
	if req.Place != nil {
		target, err := h.linkedFileSource(ref.WorkspaceID, req.Place.ID)
		if err != nil || target.ID == ref.ID {
			writeMoveRefusal(w, errDesktopDestination)
			return
		}
		into = target.ID
	}
	unlock := lockLinkedMovePair(ref.WorkspaceID, ref.ID, into)
	defer unlock()
	// The same physical Desktop can have links in several workspaces. Keep
	// and removal through different links must see one another's result.
	if h.desktopLock != nil && req.Action != "project" && (req.Approval != "" || req.Action == "keep" || req.Action == "unkeep" || req.Revision != "") {
		release := h.desktopLock()
		defer release()
	}
	if req.Action == "visit" {
		if err := h.visitDesk(r.Context(), ref, id, req.Revision, expires); err != nil {
			writeMoveRefusal(w, errDesktopChanged)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"visited": true})
		return
	}
	view, err := h.desktopListing(r.Context(), ref, id, expires, req.Manager)
	if err != nil {
		writeMoveRefusal(w, req.changed())
		return
	}
	rows, err := desktopSelection(view, req)
	fresh, witness, check := h.desktopSource(ref.WorkspaceID, ref.ID)
	if err != nil || check != nil || fresh != ref || witness != id || h.desktopOwner(r.Context(), ref.WorkspaceID) != view.owner || r.Context().Err() != nil || time.Now().Unix() >= expires {
		writeMoveRefusal(w, req.changed())
		return
	}
	if req.Manager != nil {
		m, ok := h.assignedManager(r, *req.Manager)
		if !ok || m.Root != id || len(rows) != 1 || rows[0].Folder != nil {
			writeMoveRefusal(w, errDesktopChanged)
			return
		}
	}
	if req.Action == "link" {
		answer, err := h.deskLink(ref, id, view, req, rows, expires)
		if err != nil {
			writeMoveRefusal(w, err)
			return
		}
		writeJSON(w, http.StatusOK, answer)
		return
	}
	if req.Revision != "" {
		message, err := h.deskChoice(ref, view, req, rows)
		if err != nil {
			writeMoveRefusal(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"message": message})
		return
	}
	if req.Action == "project" {
		answer, err := h.desktopProject(r.Context(), ref, id, view, rows[0], req, expires)
		if err != nil {
			writeMoveRefusal(w, err)
			return
		}
		writeJSON(w, http.StatusOK, answer)
		return
	}
	if req.Action == "move" || req.Action == "trash" {
		answer, err := h.desktopChange(r.Context(), ref, id, view, req, rows, expires)
		if err != nil {
			writeMoveRefusal(w, err)
			return
		}
		writeJSON(w, http.StatusOK, answer)
		return
	}
	if err := h.linkedMoves.keepDesktop(view, rows, req.Action == "keep"); err != nil {
		writeMoveRefusal(w, refuse(http.StatusConflict, "Could not save the choice. Check Desktop again."))
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"message": "Choice saved. No files moved."})
}
