package server

import (
	"context"
	"crypto/rand"
	_ "embed"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/homecategories"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/sessionhttp"
)

//go:embed skills/category-first-look/SKILL.md
var categoryGuideSkill string

type guideTarget struct {
	lookTarget
	model, pin, goal string
	answer           bool
}

type guideReceipt struct {
	key     string
	target  guideTarget
	expires time.Time
	guide   homecategories.Guide
}

// Each model call consumes a one-use receipt. No paths, model prose or
// evidence are stored here. Leaving the dialog never schedules another turn.
type lookGuides struct {
	mu      sync.Mutex
	pending []guideReceipt
}

func (c *lookGuides) issue(target guideTarget, guide homecategories.Guide) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	key := rand.Text()
	if len(c.pending) >= 16 {
		c.pending = slices.Delete(c.pending, 0, 1)
	}
	c.pending = append(c.pending, guideReceipt{key, target, time.Now().Add(5 * time.Minute), guide})
	return key
}

func (c *lookGuides) take(target guideTarget, key string) (homecategories.Guide, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, r := range c.pending {
		if r.key == key {
			c.pending = slices.Delete(c.pending, i, i+1)
			return r.guide, r.target == target && time.Now().Before(r.expires)
		}
	}
	return homecategories.Guide{}, false
}

// The picker discloses the destination without contacting it. For an assisted
// scan only, consume that disclosure against the pre-scan revision and the
// current provider configuration. A mismatch leaves the new scan local.
func (s *Server) offerGuide(ctx context.Context, before, current lookTarget, look *homecategories.Look, explore, goal string) map[string]any {
	reader, ok := s.Handlers.Session.CategoryReader(ctx, current.binding.UserID)
	if !ok {
		return nil
	}
	target := guideTarget{lookTarget: before, goal: goal, model: reader.Model, pin: reader.Pin}
	var approved bool
	if explore != "" {
		_, approved = s.lookGuides.take(target, explore)
	}
	target.lookTarget = current
	out := map[string]any{"model": reader.Model, "review": s.lookGuides.issue(target, homecategories.Guide{Goal: homecategories.ReviewGoal(current.category, goal)})}
	if look != nil {
		out["rows"] = look.GuideChoices(current.category)
		out["approved"] = approved
	}
	return out
}

// Check before every send and again before showing the result. A revoked or
// replaced folder invalidates the entire numbered outline, never renumber it.
func (s *Server) guideSnapshot(ctx context.Context, store homecategories.Store, scope string, t lookTarget) (*homecategories.Look, sessionhttp.FolderNamesReader, bool) {
	d, err := store.Read(ctx, scope)
	if err != nil || t.revision == "" || d.Review.Revision != t.revision || !slices.Contains(d.Review.Categories, t.category) {
		return nil, sessionhttp.FolderNamesReader{}, false
	}
	b, err := s.Handlers.Session.CategoryLookBoundary(scope)
	b.Category = t.category
	if err != nil || d.Recheck(ctx, b) || ctx.Err() != nil {
		return nil, sessionhttp.FolderNamesReader{}, false
	}
	look := d.VisibleLook(t.category)
	active, _, err := s.Storage.PersonalAssistant.ActiveLocalIdentity(ctx, t.binding.UserID)
	if err != nil || active != t.binding || look == nil {
		return nil, sessionhttp.FolderNamesReader{}, false
	}
	latest, err := store.Read(ctx, scope)
	if err != nil || latest.Review.Revision != t.revision {
		return nil, sessionhttp.FolderNamesReader{}, false
	}
	reader, ok := s.Handlers.Session.CategoryReader(ctx, t.binding.UserID)
	return look, reader, ok
}

func (s *Server) categoryGuide(w http.ResponseWriter, r *http.Request, store homecategories.Store, scope string, t lookTarget, key string, req lookRequest) {
	ctx := r.Context()
	const changed = "This review changed or expired. Reopen the category to check your folders and model."
	look, reader, ok := s.guideSnapshot(ctx, store, scope, t)
	if look == nil {
		orihttp.Conflict(w, changed)
		return
	}
	if !ok {
		orihttp.ServiceUnavailable(w, "Your Assistant needs a compatible model in Settings. You can still review the local findings.")
		return
	}
	target := guideTarget{lookTarget: t, goal: req.Goal, model: reader.Model, pin: reader.Pin, answer: req.Answer != ""}
	guide, ok := s.lookGuides.take(target, key)
	if !ok {
		orihttp.Conflict(w, changed)
		return
	}
	payload, err := guide.Payload(t.category, *look, req.Answer)
	if err != nil {
		orihttp.BadRequest(w, "No eligible folders or valid answer for this review. Check your local findings.")
		return
	}
	turn, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	reply, err := reader.Ask(turn, categoryGuideSkill, payload)
	if ctx.Err() != nil {
		return
	}
	const failed = "Your Assistant couldn’t complete this review. You can try a smaller folder or use the local findings."
	if err != nil || turn.Err() != nil || reply == nil || len(reply.ToolCalls) != 0 || categoryRequestLimited(turn, reply, err) {
		orihttp.ServiceUnavailable(w, failed)
		return
	}
	step, err := guide.Advance(reply.Content)
	if err != nil {
		orihttp.ServiceUnavailable(w, failed)
		return
	}
	if _, latest, current := s.guideSnapshot(ctx, store, scope, t); !current || latest.Model != target.model || latest.Pin != target.pin {
		orihttp.Conflict(w, changed)
		return
	}
	target.answer = true
	out := map[string]any{"step": step}
	if step.Action == "focus" {
		out["focus"] = guide.Focus()
	}
	if step.Action != "finish" {
		out["review"] = s.lookGuides.issue(target, guide)
	} else if revision, ok := guide.Revision(); ok {
		out["revise"] = s.lookGuides.issue(target, revision)
	}
	orihttp.Success(w, out)
}
