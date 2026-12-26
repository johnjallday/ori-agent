package workspace

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"slices"
	"time"
)

// ManagerAssignment identifies an explicit handoff in a single chat. It
// carries no path, prompt, approval or permission to run arbitrary tools.
type ManagerAssignment struct {
	HQ       string `json:"hq"`
	Link     string `json:"link"`
	Name     string `json:"name"`
	Instance string `json:"instance"`
	Idea     string `json:"idea"`
}

func (a ManagerAssignment) Area() string {
	switch a.Idea {
	case "tidy", "summarize":
		return "downloads"
	case "library":
		return "documents"
	case "pin", "shots", "resume":
		return "desktop"
	}
	return ""
}

// A ReviewManager is resolved from the active hire on every request.
// The librarian can offer an existing authorized report, never start a scan.
type ReviewManager struct {
	Root       string     `json:"-"`
	Name       string     `json:"name"`
	Instance   string     `json:"instance"`
	Area       string     `json:"area"`
	Character  string     `json:"character,omitempty"`
	Collection func() any `json:"-"`
}

type ManagerReviewHost interface {
	ResolveManager(*http.Request, string, string, ManagerAssignment) (ReviewManager, bool)
}

func (h *HTTPHandler) SetManagerReviews(host ManagerReviewHost) { h.managerReviews = host }

func (h *HTTPHandler) assignedManager(r *http.Request, a ManagerAssignment) (ReviewManager, bool) {
	if h.managerReviews == nil || a.Link == "" || a.Link != r.PathValue("dirId") || a.Area() == "" || a.Name == "" || a.Instance == "" || a.HQ == "" {
		return ReviewManager{}, false
	}
	m, ok := h.managerReviews.ResolveManager(r, r.PathValue("workspaceID"), r.PathValue("dirId"), a)
	return m, ok && m.Root != "" && m.Name == a.Name && m.Instance == a.Instance && m.Area == a.Area()
}

func (h *HTTPHandler) stillAssigned(r *http.Request, a *ManagerAssignment, idea string) bool {
	if a == nil || a.Idea != idea {
		return false
	}
	_, ok := h.assignedManager(r, *a)
	return ok
}

func (h *HTTPHandler) ManagerReview(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !ExactLocalOrigin(r) || !h.linkedDesktop || h.linkedMoves == nil {
		writeMoveRefusal(w, refuse(http.StatusForbidden, "Open Ideas on this Mac."))
		return
	}
	var a ManagerAssignment
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10))
	d.DisallowUnknownFields()
	if err != nil || kind != "application/json" || r.URL.RawQuery != "" || d.Decode(&a) != nil || d.Decode(new(any)) != io.EOF || a.Area() == "" {
		writeMoveRefusal(w, refuse(http.StatusBadRequest, "Choose one idea for this folder."))
		return
	}
	changed := refuse(http.StatusConflict, "Check the current manager and folder in Ideas.")
	m, ok := h.assignedManager(r, a)
	if !ok {
		writeMoveRefusal(w, changed)
		return
	}
	result, err := m.review(r.Context(), h, r.PathValue("workspaceID"), r.PathValue("dirId"), a)
	fresh, current := h.assignedManager(r, a)
	if err != nil || r.Context().Err() != nil || !current || m.Root != fresh.Root {
		writeMoveRefusal(w, changed)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"manager": m, "idea": a.Idea, "result": result})
}

// The local tools are deliberately bounded. No model, conversation history or
// background job is involved in making the initial recommendation.
func (m ReviewManager) review(ctx context.Context, h *HTTPHandler, id, link string, a ManagerAssignment) (any, error) {
	switch m.Area {
	case "documents":
		if m.Collection != nil {
			return m.Collection(), nil
		}
	case "downloads":
		return m.downloads(ctx, h, id, link, a.Idea)
	case "desktop":
		ref, witness, err := h.desktopSource(id, link)
		if err != nil {
			return nil, err
		}
		if witness != m.Root {
			return nil, ErrSourceChanged
		}
		view, err := h.desktopListing(ctx, ref, witness, time.Now().Add(linkedSelectionTTL).Unix(), &a, false)
		if err != nil {
			return nil, err
		}
		return desktopRecommendation(view, a.Idea), nil
	}
	return nil, ErrSourceChanged
}

func desktopRecommendation(view desktopView, idea string) desktopView {
	out := desktopView{Status: view.Status, Rows: []desktopRow{}}
	active := map[string]bool{}
	switch idea {
	case "shots":
		out.Preference = view.Preference
	case "pin":
		out.Writable = view.Writable
	case "resume":
		out.Insight = view.Insight
		for _, group := range view.Work {
			if !group.Finished {
				active[group.ID] = true
				out.Work = append(out.Work, deskGroupView{ID: group.ID, Title: group.Title})
			}
		}
	}
	for _, row := range view.Rows {
		loose := row.Folder == nil && !row.Kept && row.WorkID == ""
		item := desktopRow{Name: row.Name, Modified: row.Modified, Group: row.Group, Capture: row.Capture, WorkID: row.WorkID}
		switch idea {
		case "shots":
			if !loose || !row.Capture || row.Group != "Screenshots" || view.Preference.Unavailable {
				continue
			}
		case "pin":
			if !loose || !view.Writable || row.Selection == "" {
				continue
			}
			item.Selection = row.Selection
		case "resume":
			if !active[row.WorkID] && (!loose || row.Capture) {
				continue
			}
		}
		out.Rows = append(out.Rows, item)
	}
	slices.SortStableFunc(out.Rows, func(a, b desktopRow) int { return b.Modified.Compare(a.Modified) })
	if idea == "pin" && len(out.Rows) > 8 {
		out.Rows = out.Rows[:8]
	}
	return out
}
