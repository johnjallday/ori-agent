package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The Categories sheet needs only the names of categories with saved reviews.
// The look endpoints recheck folder access before returning findings.
type categoryReviewView struct {
	Renewed map[string]string `json:"renewed,omitempty"`
	homecategories.Review
	Confirmed  []string                    `json:"confirmed,omitempty"`
	Tickets    []homecategories.TicketView `json:"tickets,omitempty"`
	SavedLooks []string                    `json:"saved_looks,omitempty"`
}

func localCategoryReview(review homecategories.Review, d homecategories.Document, binding string) categoryReviewView {
	view := categoryReviewView{Review: review, Tickets: d.Pending(binding)}
	for _, name := range review.Categories {
		if d.Confirmed(name) {
			view.Confirmed = append(view.Confirmed, name)
		}
		if _, ok := d.Looks[name]; ok {
			view.SavedLooks = append(view.SavedLooks, name)
		}
	}
	return view
}

func (s *Server) handleHomeCategories(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner, ok := s.chatFolderOwner(r)
	if !ok || !workspace.ExactLocalOrigin(r) || s.Storage.PersonalAssistant == nil || s.Storage.SessionStore == nil {
		orihttp.Forbidden(w, "Open Categories locally in Ori.")
		return
	}
	var req struct {
		Idea        ideaRequest                 `json:"idea"`
		Look        lookRequest                 `json:"look"`
		Choices     *homecategories.Choices     `json:"choices"`
		HQ          string                      `json:"hq"`
		Action      string                      `json:"action"`
		Revision    string                      `json:"revision"`
		Roots       []string                    `json:"roots"`
		Edit        *homecategories.Edit        `json:"edit"`
		Review      string                      `json:"review"`
		Selection   homecategories.Selection    `json:"selection"`
		Assignments []homecategories.Assignment `json:"assignments"`
		Labels      []string                    `json:"labels"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF {
		_ = orihttp.RespondBadRequest(w, "Check the information in Categories.")
		return
	}
	ctx := r.Context()
	binding, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, owner)
	if err != nil || binding.HQWorkspaceID != req.HQ {
		orihttp.Forbidden(w, "Reopen Categories with your active Assistant.")
		return
	}
	scope := homecategories.Scope(owner, req.HQ, binding.AssistantID)
	if req.Action == "locations" {
		locations, err := s.Handlers.Session.CategoryLocations(ctx, scope)
		if err != nil {
			orihttp.InternalError(w, "Couldn’t list Home folders. You can still choose the other locations.")
			return
		}
		if current, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, owner); err != nil || current != binding {
			orihttp.Forbidden(w, "Reopen Categories with your active Assistant.")
			return
		}
		orihttp.Success(w, locations)
		return
	}
	store := homecategories.Store{DB: s.Storage.SessionStore.DB().DB}
	d, err := store.Read(ctx, scope)
	if err != nil {
		orihttp.InternalError(w, "Couldn’t read your categories. Try again.")
		return
	}
	if req.Action == "ideas" {
		s.categoryIdeas(w, r, store, scope, binding, d, req.Revision, req.Idea)
		return
	}
	if req.Action == "open" || req.Action == "navigation" {
		if current, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, owner); err != nil || current != binding {
			orihttp.Forbidden(w, "Reopen Categories with your active Assistant.")
			return
		}
		if req.Action == "navigation" {
			// Places is visible across pages. Keep paths, sharing decisions
			// and scan details inside the explicitly opened review.
			type entry struct {
				Name     string `json:"name"`
				Count    int    `json:"count"`
				Findings int    `json:"findings"`
			}
			counts := make(map[string]int)
			for _, f := range d.Review.Folders {
				counts[f.Category]++
			}
			items := make([]entry, 0, len(d.Review.Categories))
			for _, name := range d.Review.Categories {
				// Away results can arrive without an open sheet. Verify them
				// before showing a count, without a new listing or model call.
				if d.Looks[name].Snapshot.Stamps != nil {
					b, err := s.Handlers.Session.CategoryLookBoundary(scope)
					if err != nil {
						delete(d.Looks, name)
					} else {
						b.Category = name
						d.Recheck(ctx, b)
					}
				}
				items = append(items, entry{Name: name, Count: counts[name], Findings: len(d.VisibleLook(name).Matches())})
			}
			orihttp.Success(w, map[string]any{"categories": items})
		} else {
			orihttp.Success(w, localCategoryReview(d.Review, d, ticketBinding(binding)))
		}
		return
	}
	if req.Revision != d.Review.Revision {
		orihttp.Conflict(w, "Your categories changed. Reopen Categories to review them.")
		return
	}
	switch req.Action {
	case "away-queue", "away-withdraw":
		ticket := req.Look
		key := ticketBinding(binding)
		if req.Action == "away-withdraw" {
			err = d.Withdraw(key, ticket.Category, ticket.Ticket)
		} else {
			boundary, e := s.Handlers.Session.CategoryLookBoundary(scope)
			if e != nil || s.away == nil {
				orihttp.ServiceUnavailable(w, "Away Mode is unavailable.")
				return
			}
			target := lookTarget{binding, d.Review.Revision, ticket.Category}
			boundary.Category = ticket.Category
			roots, excluded, ok := s.lookChoices.selection(target, ticket)
			if !ok || ticket.Depth == nil || ticket.CheckGit || ticket.Explore != "" || ticket.Ticket != "" {
				orihttp.Conflict(w, "Choose folders and a depth again.")
				return
			}
			boundary.Excluded = excluded
			err = d.Queue(boundary, key, roots, *ticket.Depth)
		}
		if err != nil {
			orihttp.Conflict(w, "This choice changed or expired. Reopen Categories to check your tickets.")
			return
		}
	case "look-guide":
		s.categoryGuide(w, r, store, scope, lookTarget{binding, d.Review.Revision, req.Look.Category}, req.Review, req.Look)
		return
	case "look-open", "look-browse", "look-start", "look-dismiss", "look-forget":
		s.categoryLook(w, r, store, scope, binding, d, req.Action, req.Look)
		return
	case "discover-preview", "discover", "discover-next", "refine-preview", "refine", "refine-next":
		s.refineHomeCategories(w, r, binding, d, req.Action, req.Review, req.Selection)
		return
	case "add-categories":
		if d.AddCategories(req.Labels) != nil {
			orihttp.BadRequest(w, "Choose up to 30 distinct new category names without paths or private credentials.")
			return
		}
	case "apply":
		if d.Apply(req.Assignments) != nil {
			_ = orihttp.RespondBadRequest(w, "Check your folder choices and category names.")
			return
		}
	case "scan", "scan-discover":
		scan := s.Handlers.Session.ScanCategories
		if req.Action == "scan-discover" {
			scan = s.Handlers.Session.DiscoverCategoryNames
		}
		review, err := scan(ctx, scope, req.Roots)
		if errors.Is(err, sessionhttp.ErrCategoryLocationChanged) {
			orihttp.Conflict(w, "A Home folder changed. Refresh the Home folders and choose again.")
			return
		}
		if err != nil {
			_ = orihttp.RespondBadRequest(w, "Couldn’t scan these locations. Check your selection and retry.")
			return
		}
		if req.Action == "scan-discover" {
			d.Discover(review)
		} else {
			d.Scanned(review)
		}
	case "share":
		if req.Choices == nil || d.Share(*req.Choices) != nil {
			_ = orihttp.RespondBadRequest(w, "Review which category names and locations to remember.")
			return
		}
	case "edit":
		if req.Edit == nil || d.Edit(*req.Edit) != nil {
			_ = orihttp.RespondBadRequest(w, "Check your folder choices and use a unique category name of up to 60 characters.")
			return
		}
	default:
		_ = orihttp.RespondBadRequest(w, "Unknown Categories action.")
		return
	}
	current, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, owner)
	if err != nil || current != binding {
		orihttp.Forbidden(w, "Reopen Categories with your active Assistant.")
		return
	}
	review, err := store.Save(ctx, scope, d)
	switch {
	case errors.Is(err, homecategories.ErrChanged):
		orihttp.Conflict(w, "Your categories changed. Reopen Categories to review them.")
	case err != nil:
		orihttp.InternalError(w, "Couldn’t save your changes. Try again.")
	default:
		view := localCategoryReview(review, d, ticketBinding(binding))
		if (req.Action == "away-queue" || req.Action == "away-withdraw") && req.Look.KeepCategory != "" && req.Look.KeepCategory != req.Look.Category {
			target := lookTarget{binding, req.Revision, req.Look.KeepCategory}
			view.Renewed = s.lookChoices.renew(target, review.Revision, req.Look.KeepKeys)
		}
		orihttp.Success(w, view)
	}
}
