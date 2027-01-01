package server

import (
	"net/http"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

type ideaRequest struct {
	ProductionGoal bool   `json:"production_goal"`
	ReviewProject  bool   `json:"review_project"`
	Assistant      string `json:"assistant_id"`
	ID             string `json:"id"`
}

// Separate from category discovery, Assistant memory and the one-use guide.
// Only the host can supply evidence. Never accept a prompt or a folder path.
type localIdea struct {
	ID        string       `json:"id"`
	Kind      string       `json:"kind"`
	Category  string       `json:"category,omitempty"`
	Music     string       `json:"music,omitempty"`
	Project   *ideaProject `json:"project,omitempty"`
	Confirmed bool         `json:"confirmed,omitempty"`
}

type ideaShelf struct {
	Partial    []string            `json:"partial,omitempty"`
	Unverified map[string][]string `json:"unverified,omitempty"`
	Revision   string              `json:"revision"`
	Ideas      []localIdea         `json:"ideas"`
}

func starterShelf(scope string, d homecategories.Document) ideaShelf {
	view := ideaShelf{Revision: d.Review.Revision}
	add := func(category string, confirmed bool) {
		for _, kind := range []string{"manage", "improve", "create"} {
			view.Ideas = append(view.Ideas, localIdea{
				ID: digestOf([]string{scope, category, kind}), Kind: kind, Category: category, Confirmed: confirmed,
			})
		}
	}
	add("", false)
	for _, name := range d.Review.Categories {
		add(name, d.Confirmed(name))
	}
	return view
}

func (s *Server) categoryIdeas(w http.ResponseWriter, r *http.Request, store homecategories.Store, scope string, binding personalassistant.KnowledgeBinding, d homecategories.Document, revision string, req ideaRequest) {
	ctx := r.Context()
	if req.Assistant == "" || req.Assistant != binding.AssistantID {
		orihttp.Forbidden(w, "Reopen Ideas with your active Assistant.")
		return
	}
	view := starterShelf(scope, d)
	if m := s.musicIdea(scope, d, req.ProductionGoal); m != nil {
		view.Ideas = append(view.Ideas, *m)
	}
	write := s.projectIdeas(ctx, scope, &d, &view)
	if ctx.Err() != nil {
		return
	}
	if req.ID != "" {
		for _, i := range view.Ideas {
			if i.ID == req.ID && i.Project != nil {
				target := s.projectTarget(binding, i.Project.source)
				i.Project.Target = &target
			}
		}
	}
	if active, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, binding.UserID); err != nil || active != binding {
		orihttp.Forbidden(w, "Reopen Ideas with your active Assistant.")
		return
	}
	if write {
		next, err := store.Save(ctx, scope, d)
		if err != nil {
			orihttp.Conflict(w, "Reopen Ideas to check your findings.")
			return
		}
		view.Revision = next.Revision
	}
	if current, err := store.Read(ctx, scope); err != nil || current.Review.Revision != view.Revision || (req.ID != "" && revision != view.Revision) {
		orihttp.Conflict(w, "Your ideas changed. Reopen Ideas to check again.")
		return
	}
	if req.ID != "" {
		for _, idea := range view.Ideas {
			if idea.ID == req.ID {
				if req.ReviewProject {
					if idea.Project == nil {
						orihttp.BadRequest(w, "Choose a project.")
						return
					}
					id, err := s.reviewProject(ctx, binding, idea.Project)
					if err != nil {
						orihttp.Conflict(w, "Check this project and finish any open review first.")
						return
					}
					orihttp.Success(w, map[string]string{"id": idea.ID, "offer": id})
					return
				}
				orihttp.Success(w, idea)
				return
			}
		}
		orihttp.Conflict(w, "That idea is no longer available.")
		return
	}
	orihttp.Success(w, view)
}
