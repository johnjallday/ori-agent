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

// Relationship state also changes for unrelated previews. Durable
// ticket identity follows the actual owner, Assistant and HQ seat.
func ticketBinding(b personalassistant.KnowledgeBinding) string {
	return digestOf([]string{b.UserID, b.AssistantID, b.HQWorkspaceID, b.EntryAgentInstanceID})
}

type lookRequest struct {
	Goal         string   `json:"goal"`
	Hints        []string `json:"hints"`
	KeepCategory string   `json:"keep_category"`
	KeepKeys     []string `json:"keep_keys"`
	Depth        *int     `json:"depth"`
	Ticket       string   `json:"ticket"`
	Explore      string   `json:"explore"`
	Answer       string   `json:"answer"`
	Finding      string   `json:"finding"`
	CheckGit     bool     `json:"check_git"`
	Category     string   `json:"category"`
	Inside       string   `json:"inside"`
	Exclude      []string `json:"exclude"`
	Picks        []string `json:"picks"`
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

// Carry the foreground picker across this caller's own Away edit only.
// Rotate the opaque keys without extending expiry or resolving new paths.
func (c *lookChoices) renew(target lookTarget, revision string, keys []string) map[string]string {
	if len(keys) > 8192 {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	renewed := make(map[string]string, len(keys))
	now := time.Now()
	for _, old := range keys {
		item, ok := c.pending[old]
		if !ok || item.target != target || !now.Before(item.expires) {
			continue
		}
		delete(c.pending, old)
		item.target.revision = revision
		key := rand.Text()
		c.pending[key] = item
		renewed[old] = key
	}
	return renewed
}

func (c *lookChoices) resolve(target lookTarget, key string) (homecategories.Location, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	p, ok := c.pending[key]
	return p.folder, ok && p.target == target && time.Now().Before(p.expires)
}

func (c *lookChoices) selection(target lookTarget, req lookRequest) (roots, excluded []homecategories.Location, ok bool) {
	if len(req.Picks) > homecategories.MaxPicks || len(req.Exclude) > 500 {
		return nil, nil, false
	}
	resolve := func(keys []string) ([]homecategories.Location, bool) {
		var out []homecategories.Location
		for _, key := range keys {
			loc, valid := c.resolve(target, key)
			if !valid {
				return nil, false
			}
			out = append(out, loc)
		}
		return out, true
	}
	roots, ok = resolve(req.Picks)
	if !ok {
		return nil, nil, false
	}
	excluded, ok = resolve(req.Exclude)
	return
}

func (s *Server) categoryLook(w http.ResponseWriter, r *http.Request, store homecategories.Store, scope string, binding personalassistant.KnowledgeBinding, d homecategories.Document, action string, req lookRequest) {
	ctx := r.Context()
	target := lookTarget{binding, d.Review.Revision, req.Category}
	if target.revision == "" || !slices.Contains(d.Review.Categories, req.Category) {
		orihttp.BadRequest(w, "Choose a saved category.")
		return
	}
	if req.Goal != "" && (!d.Confirmed(req.Category) || homecategories.ReviewGoal(req.Category, req.Goal) == "" || req.CheckGit || req.Explore != "") {
		orihttp.BadRequest(w, "Choose a goal and review the local findings first.")
		return
	}
	boundary, err := s.Handlers.Session.CategoryLookBoundary(scope)
	if err != nil {
		orihttp.ServiceUnavailable(w, "Your Home folders aren’t available. Try again.")
		return
	}
	expired := func() {
		orihttp.Conflict(w, "This folder choice changed or expired. Reopen the category and choose again.")
	}
	result := map[string]any{}
	boundary.Category = req.Category
	write := false
	before := target
	var explore string
	var reasons []string
	var choices, approved []homecategories.Location
	switch action {
	case "look-open":
		// No discovery, refresh or pointer read on replay.
	case "look-dismiss":
		if d.Dismiss(req.Category, req.Finding) != nil {
			expired()
			return
		}
		write = true
	case "look-forget":
		delete(d.Looks, req.Category)
		delete(d.Away, req.Category)
		write = true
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
		explore = req.Explore
		if len(req.Picks) > homecategories.MaxPicks || len(req.Exclude) > 500 {
			orihttp.BadRequest(w, "Too many folder choices.")
			return
		}
		roots, excluded, ok := s.lookChoices.selection(target, req)
		if !ok {
			expired()
			return
		}
		boundary.Excluded = excluded
		if req.Goal != "" {
			if !boundary.CurrentSelection(roots) {
				expired()
				return
			}
			boundary.StampListings = true
			approved = roots
		}
		boundary.CheckGit = req.CheckGit
		look, err := boundary.Inspect(ctx, roots)
		if err != nil {
			orihttp.BadRequest(w, "Choose 1–12 separate folders. Leave out a parent if you choose a folder inside it.")
			return
		}
		d.RememberLook(boundary, look)
		write = true
	}
	if action != "look-browse" {
		// Resolve guards again after the foreground walk. Never commit an
		// interrupted refresh or return results against changed policy.
		fresh, err := s.Handlers.Session.CategoryLookBoundary(scope)
		if err != nil || fresh.Home != boundary.Home {
			expired()
			return
		}
		fresh.Category = req.Category
		if approved != nil {
			fresh.Excluded = boundary.Excluded
			if !fresh.CurrentSelection(approved) {
				expired()
				return
			}
		}
		write = d.Recheck(ctx, fresh) || write
		if req.Goal != "" {
			hints, skipped := d.GoalHints(ctx, fresh, req.Hints)
			for _, hint := range hints {
				choices = append(choices, hint.Folder)
				reasons = append(reasons, hint.Reason)
			}
			result["hint_reasons"] = reasons
			result["hints_skipped"] = skipped
		}
	}
	if ctx.Err() != nil {
		return
	}
	if active, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, binding.UserID); err != nil || active != binding {
		orihttp.Forbidden(w, "Reopen Categories with your active Assistant.")
		return
	}
	if write {
		review, err := store.Save(ctx, scope, d)
		if err != nil {
			expired()
			return
		}
		target.revision = review.Revision
	} else if current, err := store.Read(ctx, scope); err != nil || current.Review.Revision != target.revision {
		expired()
		return
	}
	if action != "look-browse" {
		result["look_revision"] = target.revision
		result["tickets"] = d.Pending(ticketBinding(binding))
		look := d.VisibleLook(req.Category)
		result["guide"] = s.offerGuide(ctx, before, target, look, explore, req.Goal)
		if look != nil {
			result["look"] = look
			result["matches"] = look.Matches()
			result["picked"] = s.lookChoices.offer(target, look.Roots)
			result["excluded"] = s.lookChoices.offer(target, d.Looks[req.Category].Excluded)
		}
		if req.Goal == "" {
			for _, f := range d.Review.Folders {
				if f.Category == req.Category {
					choices = append(choices, homecategories.Location{Path: f.Path, ID: f.ID})
				}
			}
		}
	}
	result["choices"] = s.lookChoices.offer(target, choices)
	orihttp.Success(w, result)
}
