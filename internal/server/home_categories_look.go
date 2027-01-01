package server

import (
	"crypto/rand"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalassistant"
)

type lookRequest struct {
	CheckGit bool     `json:"check_git"`
	Category string   `json:"category"`
	Inside   string   `json:"inside"`
	Exclude  []string `json:"exclude"`
	Picks    []string `json:"picks"`
}

type lookTarget struct {
	binding            personalassistant.KnowledgeBinding
	revision, category string
}

type lookChoice struct {
	target  lookTarget
	folder  homecategories.Location
	expires time.Time
}

// The client can only return an opaque key from a same-category listing.
// Neither a saved grouping, nor a stale page grants a future look.
type lookChoices struct {
	mu      sync.Mutex
	pending map[string]lookChoice
}

func (c *lookChoices) offer(target lookTarget, folders []homecategories.Location) []homecategories.Location {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	for k, item := range c.pending {
		if !item.expires.After(now) {
			delete(c.pending, k)
		}
	}
	if c.pending == nil || len(c.pending)+len(folders) > 8192 {
		c.pending = make(map[string]lookChoice)
	}
	choices := make([]homecategories.Location, 0, len(folders))
	for _, folder := range folders {
		key := rand.Text()
		c.pending[key] = lookChoice{target, folder, now.Add(10 * time.Minute)}
		choices = append(choices, homecategories.Location{Path: folder.Path, ID: key})
	}
	return choices
}

func (c *lookChoices) resolve(target lookTarget, key string) (homecategories.Location, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	p, ok := c.pending[key]
	return p.folder, ok && p.target == target && time.Now().Before(p.expires)
}

func (s *Server) categoryLook(w http.ResponseWriter, r *http.Request, store homecategories.Store, scope string, binding personalassistant.KnowledgeBinding, d homecategories.Document, action string, req lookRequest) {
	ctx := r.Context()
	target := lookTarget{binding, d.Review.Revision, req.Category}
	if target.revision == "" || !slices.Contains(d.Review.Categories, req.Category) {
		orihttp.BadRequest(w, "Choose a saved category.")
		return
	}
	boundary, err := s.Handlers.Session.CategoryLookBoundary(scope)
	if err != nil {
		orihttp.ServiceUnavailable(w, "Your Home folders aren’t available. Try again.")
		return
	}
	expired := func() {
		orihttp.Conflict(w, "This folder choice changed or expired. Reopen First Look and choose again.")
	}
	result := map[string]any{}
	var choices []homecategories.Location
	switch action {
	case "look-open":
		for _, f := range d.Review.Folders {
			if f.Category == req.Category {
				choices = append(choices, homecategories.Location{Path: f.Path, ID: f.ID})
			}
		}
	case "look-browse":
		var parent homecategories.Location
		if req.Inside != "" {
			var ok bool
			if parent, ok = s.lookChoices.resolve(target, req.Inside); !ok {
				expired()
				return
			}
		}
		var more bool
		choices, more, err = boundary.Browse(ctx, parent)
		if err != nil {
			orihttp.BadRequest(w, "This folder is inaccessible or changed. Choose another folder.")
			return
		}
		result["more"] = more
	case "look-start":
		if len(req.Picks) > homecategories.MaxPicks || len(req.Exclude) > 500 {
			orihttp.BadRequest(w, "Too many folder choices.")
			return
		}
		for _, key := range req.Exclude {
			folder, ok := s.lookChoices.resolve(target, key)
			if !ok {
				expired()
				return
			}
			boundary.Excluded = append(boundary.Excluded, folder)
		}
		var roots []homecategories.Location
		for _, key := range req.Picks {
			folder, ok := s.lookChoices.resolve(target, key)
			if !ok {
				expired()
				return
			}
			roots = append(roots, folder)
		}
		boundary.Category = req.Category
		boundary.CheckGit = req.CheckGit
		look, err := boundary.Inspect(ctx, roots)
		if err != nil {
			orihttp.BadRequest(w, "Choose 1–12 separate folders. Leave out a parent if you choose a folder inside it.")
			return
		}
		result["look"] = look
	}
	if ctx.Err() != nil {
		return
	}
	if active, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, binding.UserID); err != nil || active != binding {
		orihttp.Forbidden(w, "Reopen Categories with your active Assistant.")
		return
	}
	if current, err := store.Read(ctx, scope); err != nil || current.Review.Revision != target.revision {
		expired()
		return
	}
	if action != "look-start" {
		result["choices"] = s.lookChoices.offer(target, choices)
	}
	orihttp.Success(w, result)
}
