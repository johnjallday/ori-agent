package server

import (
	"net/http"
	"slices"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

type ideaRequest struct {
	PlanCategory   string `json:"plan_category"`
	CountsOnly     bool   `json:"counts_only"`
	Decision       string `json:"decision"`
	Choices        string `json:"choices"`
	ProductionGoal bool   `json:"production_goal"`
	ReviewProject  bool   `json:"review_project"`
	Assistant      string `json:"assistant_id"`
	ID             string `json:"id"`
}

// Separate from category discovery, Assistant memory and the one-use guide.
// Only the host can supply evidence. Never accept a prompt or a folder path.
type localIdea struct {
	Goal      string       `json:"goal,omitempty"`
	Saved     bool         `json:"saved,omitempty"`
	ID        string       `json:"id"`
	Kind      string       `json:"kind"`
	Category  string       `json:"category,omitempty"`
	Music     string       `json:"music,omitempty"`
	Project   *ideaProject `json:"project,omitempty"`
	Confirmed bool         `json:"confirmed,omitempty"`
}

type categoryIdeaCount struct {
	Ideas int `json:"ideas"`
	Saved int `json:"saved"`
}

// An expanded category in Places gets just totals. A project can appear in
// multiple category filters, but only once within each of them.
func (v ideaShelf) counts() map[string]categoryIdeaCount {
	counts := make(map[string]categoryIdeaCount, len(v.Categories))
	for _, name := range v.Categories {
		counts[name] = categoryIdeaCount{}
	}
	for _, idea := range v.Ideas {
		names := []string{idea.Category}
		if idea.Project != nil {
			names = idea.Project.Categories
		}
		for _, name := range names {
			c, ok := counts[name]
			if !ok {
				continue
			}
			c.Ideas++
			if idea.Saved {
				c.Saved++
			}
			counts[name] = c
		}
	}
	return counts
}

type ideaShelf struct {
	FindingsChanged bool                `json:"findings_changed,omitempty"`
	Categories      []string            `json:"categories,omitempty"`
	Choices         string              `json:"choices"`
	MusicDismissed  bool                `json:"music_dismissed,omitempty"`
	Partial         []string            `json:"partial,omitempty"`
	Unverified      map[string][]string `json:"unverified,omitempty"`
	Revision        string              `json:"revision"`
	Ideas           []localIdea         `json:"ideas"`
}

func starterShelf(scope string, d homecategories.Document) ideaShelf {
	view := ideaShelf{Revision: d.Review.Revision, Categories: d.Review.Categories}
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

// A dismissal follows a project across refreshed looks. A bookmark requires
// the same visible evidence, even if a later look finds a same-named folder.
func (i localIdea) choiceKey() string {
	if i.Project != nil {
		return i.Project.source.Folder.ID
	}
	return i.ID
}

func (i localIdea) witness() string {
	if i.Project != nil {
		return i.ID
	}
	if i.Music != "" && !i.Confirmed {
		return "goal"
	}
	if i.Confirmed {
		return "confirmed"
	}
	return "starter"
}

func (v *ideaShelf) applyChoices(c homecategories.IdeaChoices, id string) *localIdea {
	v.Choices = c.Revision
	visible := v.Ideas[:0]
	var pick *localIdea
	for _, idea := range v.Ideas {
		if c.Dismissed[idea.choiceKey()] {
			continue
		}
		idea.Saved = c.Saved[idea.choiceKey()] == idea.witness()
		if idea.ID == id {
			pick = &idea
		}
		visible = append(visible, idea)
	}
	v.Ideas = visible
	return pick
}

func (s *Server) categoryIdeas(w http.ResponseWriter, r *http.Request, store homecategories.Store, scope string, binding personalassistant.KnowledgeBinding, d homecategories.Document, revision string, req ideaRequest) {
	ctx := r.Context()
	if req.Assistant == "" || req.Assistant != binding.AssistantID {
		orihttp.Forbidden(w, "Reopen Ideas with your active Assistant.")
		return
	}
	if req.CountsOnly && (req.ID != "" || req.Decision != "" || req.ReviewProject || req.ProductionGoal) {
		orihttp.BadRequest(w, "Choose a single idea action.")
		return
	}
	expired := func() { orihttp.Conflict(w, "Your ideas changed. Reopen Ideas to check again.") }
	choices, err := store.ReadIdeas(ctx, scope)
	if err != nil || (req.ID != "" && (revision != d.Review.Revision || req.Choices != choices.Revision)) {
		expired()
		return
	}
	// The goal picker only needs static plans and plugin readiness. Do not
	// enumerate or recheck unrelated software projects to show a local plan.
	plans := req.PlanCategory != ""
	if plans && (req.CountsOnly || req.ReviewProject || req.ProductionGoal || !d.Confirmed(req.PlanCategory) || revision != d.Review.Revision) {
		expired()
		return
	}
	view := starterShelf(scope, d)
	for _, category := range d.Review.Categories {
		if !d.Confirmed(category) || (plans && req.PlanCategory != category) {
			continue
		}
		keys := []string{"find"}
		if homecategories.Production(category) {
			keys = []string{"track", "revisit", "session", "release"}
		}
		for _, key := range keys {
			id := digestOf([]string{scope, category, "plan", key})
			// Keep the standard Ideas shelf unchanged until a plan is saved.
			if plans || choices.Saved[id] != "" {
				view.Ideas = append(view.Ideas, localIdea{ID: id, Category: category, Confirmed: true, Kind: "plan", Goal: key})
			}
		}
	}
	musicID := digestOf([]string{scope, "music-base"})
	view.MusicDismissed = choices.Dismissed[musicID]
	if !view.MusicDismissed && (!plans || homecategories.Production(req.PlanCategory)) {
		if m := s.musicIdea(musicID, d, req.ProductionGoal || choices.Saved[musicID] == "goal"); m != nil {
			view.Ideas = append(view.Ideas, *m)
		}
	}
	if plans {
		view.Ideas = slices.DeleteFunc(view.Ideas, func(i localIdea) bool { return i.Category != req.PlanCategory })
	}
	// A standalone exercise has no dependency on any project folder.
	// Recheck filesystem evidence only for a shelf read or a project action.
	standalone := slices.ContainsFunc(view.Ideas, func(i localIdea) bool { return i.ID == req.ID })
	write := !plans && !standalone && s.projectIdeas(ctx, scope, &d, &view)
	if ctx.Err() != nil {
		return
	}
	pick := view.applyChoices(choices, req.ID)
	if pick != nil && pick.Project != nil {
		dest := s.projectTarget(binding, pick.Project.source)
		pick.Project.Target = &dest
	}
	if active, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, binding.UserID); err != nil || active != binding {
		orihttp.Forbidden(w, "Reopen Ideas with your active Assistant.")
		return
	}
	// Showing totals never commits a changed look or interrupts an open review.
	if write && !req.CountsOnly {
		next, err := store.Save(ctx, scope, d)
		if err != nil || req.ID != "" {
			expired()
			return
		}
		view.Revision = next.Revision
		view.FindingsChanged = true
	}
	if current, err := store.Read(ctx, scope); err != nil || current.Review.Revision != view.Revision {
		expired()
		return
	}
	if latest, err := store.ReadIdeas(ctx, scope); err != nil || latest.Revision != choices.Revision {
		expired()
		return
	}
	switch {
	case req.CountsOnly:
		orihttp.Success(w, map[string]any{"counts": view.counts()})
	case req.ID == "" && !req.ReviewProject && req.Decision == "":
		orihttp.Success(w, view)
	case pick == nil || (req.ReviewProject && req.Decision != ""):
		expired()
	case req.ReviewProject:
		if pick.Project == nil {
			expired()
			return
		}
		id, err := s.reviewProject(ctx, binding, pick.Project)
		if err != nil {
			orihttp.Conflict(w, "Check this project and finish any open review first.")
			return
		}
		orihttp.Success(w, map[string]string{"id": pick.ID, "offer": id})
	case req.Decision != "":
		switch req.Decision {
		case "save":
			choices.Saved[pick.choiceKey()] = pick.witness()
		case "unsave":
			delete(choices.Saved, pick.choiceKey())
		case "dismiss":
			delete(choices.Saved, pick.choiceKey())
			choices.Dismissed[pick.choiceKey()] = true
		default:
			orihttp.BadRequest(w, "Choose an idea action.")
			return
		}
		if store.SaveIdeas(ctx, scope, revision, choices) != nil {
			expired()
			return
		}
		orihttp.Success(w, map[string]string{"id": pick.ID})
	default:
		orihttp.Success(w, pick)
	}
}
