package workspaceapp

import (
	"context"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Each supported workspace has one fictional account. Its local destination
// is chosen separately, never inferred from the site's name or page text.
type browserProcedure struct {
	ID       string      `json:"id"`
	Parent   string      `json:"parent"`
	Name     string      `json:"name"`
	Plan     readingPlan `json:"plan"`
	Paused   bool        `json:"paused,omitempty"`
	Imported *time.Time  `json:"imported,omitempty"`
	Failed   *time.Time  `json:"failed,omitempty"`
	Stop     string      `json:"stop,omitempty"`
}

func (s State) browserTarget(parent string) (site, name string) {
	if s.Active == nil || s.Active.ManualOnly {
		return "", ""
	}
	if s.Active.Statements {
		if s.Setup != nil && parent != "" && !s.Active.DepositsOnly {
			for _, a := range s.Setup.Accounts {
				if a.Kind == "Credit cards" && a.ID == parent {
					return "card", a.Name
				}
			}
		}
		return "", ""
	}
	if parent != "" {
		return "", ""
	}
	for _, required := range []Field{{"Name", "text", true}, {"Due date", "date", false}, {"Returned", "check", false}} {
		if !slices.Contains(s.Active.Fields, required) {
			return "", ""
		}
	}
	return "library", s.Active.Collection
}

type browserService struct {
	run  func(context.Context, readingPlan) observation
	jobs sync.Map // owner/workspace/Vault -> immutable *browserJob, never serialized
}

type browserJob struct {
	vault, scope, previous, token string
	revision, version             int64
	cancel                        context.CancelFunc
	until                         time.Time
	teaching                      bool
	procedure                     browserProcedure
	result                        observation
}

func (s *browserService) lock(vault string) {
	s.jobs.Range(func(key, value any) bool {
		job := value.(*browserJob)
		if vault == "" || job.vault == vault {
			job.cancel()
			s.jobs.CompareAndDelete(key, job)
		}
		return true
	})
}

// Called after every successful encrypted CAS (including pause, revoke,
// changing the design and background writes). Do not cancel a newer session.
func (s *browserService) changed(owner string, c command, revision int64) {
	key := sourceKey([]string{owner, c.Workspace, c.Vault})
	if value, ok := s.jobs.Load(key); ok {
		job := value.(*browserJob)
		if job.revision < revision {
			job.cancel()
			s.jobs.CompareAndDelete(key, job)
		}
	}
}

// Replace only an abandoned preview, never an active session. A second
// document cannot confirm the previous document's result, even with its ID.
func (s *browserService) reserve(key string, job *browserJob) bool {
	previous, loaded := s.jobs.LoadOrStore(key, job)
	return !loaded || previous.(*browserJob).token != "" && s.jobs.CompareAndSwap(key, previous, job)
}

func (s *browserService) expire(key, token string) {
	if value, ok := s.jobs.Load(key); ok && value.(*browserJob).token == token {
		s.jobs.CompareAndDelete(key, value)
	}
}

func (s *browserService) take(key string, c command, version int64) *browserJob {
	value, ok := s.jobs.Load(key)
	if !ok {
		return nil
	}
	job := value.(*browserJob)
	if c.Review == "" || job.token != c.Review || job.scope != c.Scope || job.revision != c.Revision || job.version != version ||
		time.Now().After(job.until) || job.procedure.Parent != c.Parent || job.previous != c.ID {
		return nil
	}
	if c.Mode != "discard" && job.teaching != (c.Mode == "keep" || c.Mode == "keep-import") {
		return nil
	}
	if !s.jobs.CompareAndDelete(key, job) {
		return nil
	}
	return job
}

func (h *Handler) browserRequest(w http.ResponseWriter, r *http.Request, owner string, ws *workspace.Workspace, c command, out *response) {
	if c.surface == "" || c.Scope == "" || out.Active == nil {
		bad(w, 403, "Open the private browser controls in Overview")
		return
	}
	p := out.Browser
	if p == nil && (c.ID != "" || c.Mode == "read") || p != nil && (c.ID != p.ID || c.Parent != p.Parent) {
		conflict(w)
		return
	}
	ctx := r.Context()
	if c.Mode == "pause" || c.Mode == "resume" || c.Mode == "revoke" {
		if p == nil || c.Mode == "resume" && out.Active.ManualOnly {
			conflict(w)
			return
		}
		if c.Mode == "revoke" {
			out.Browser = nil
		} else {
			p.Paused = c.Mode == "pause"
		}
		h.commitReview(ctx, w, owner, ws, c, *out)
		return
	}
	key := sourceKey([]string{owner, ws.ID, c.Vault})
	site, name := out.browserTarget(c.Parent)
	if site == "" || p != nil && (p.Paused || p.Name != name || p.Plan.Site != site) {
		bad(w, 422, "Choose a supported destination and check your saved instructions first")
		return
	}
	switch c.Mode {
	case "teach", "read":
		job := browserJob{vault: c.Vault, scope: c.Scope, revision: c.Revision, version: ws.Version, previous: c.ID, teaching: c.Mode == "teach"}
		if job.teaching {
			job.procedure = browserProcedure{ID: uuid.NewString(), Parent: c.Parent, Name: name, Plan: readingPlan{Site: site, Fields: []string{}}}
			if p != nil {
				job.procedure.Imported = p.Imported
			}
		} else {
			job.procedure = *p
		}
		h.openBrowser(ctx, w, owner, ws, c, out, key, job)
		return
	case "discard", "keep", "keep-import", "import":
		job := h.browser.take(key, c, ws.Version)
		if job == nil {
			conflict(w)
			return
		}
		if c.Mode == "discard" {
			send(w, struct{}{})
			return
		}
		if c.Mode != "keep" {
			if _, err := out.importReading(job.procedure, job.result); err != nil {
				conflict(w)
				return
			}
			now := time.Now().UTC()
			job.procedure.Imported, job.procedure.Failed, job.procedure.Stop = &now, nil, ""
			out.Calculated = nil
		}
		out.Browser = &job.procedure
		h.commitReview(ctx, w, owner, ws, c, *out)
	default:
		bad(w, 400, "Unsupported browser operation")
	}
}

func (h *Handler) openBrowser(ctx context.Context, w http.ResponseWriter, owner string, ws *workspace.Workspace, c command, out *response, key string, job browserJob) {
	launch, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	job.cancel = cancel
	if !h.browser.reserve(key, &job) {
		bad(w, 422, "Finish the current browser read first")
		return
	}
	defer h.browser.jobs.CompareAndDelete(key, &job)
	if h.check(launch, owner, c, false) != nil {
		conflict(w)
		return
	}
	result := h.browser.run(launch, job.procedure.Plan)
	current, err := h.resolve(ctx, owner, ws.ID, false)
	if launch.Err() != nil || err != nil || current.Version != ws.Version || !current.CreatedAt.Equal(ws.CreatedAt) || h.check(ctx, owner, c, false) != nil {
		conflict(w)
		return
	}
	if !result.matches(job.procedure.Plan) {
		// Do not log or display arbitrary helper output. A failed read retains
		// the last import and all saved instructions, never a partial result.
		reason := map[string]string{"expired": "Sign-in expired", "destination": "Unexpected destination", "account": "Wrong account", "layout": "Changed or ambiguous layout. Reteach the page", "closed": "Browser closed"}[result.Stop]
		if reason == "" {
			reason = "Unsupported page or browser"
		}
		if out.Browser == nil || result.Stop == "closed" {
			bad(w, 422, reason+". Nothing imported")
			return
		}
		now := time.Now().UTC()
		out.Browser.Stop, out.Browser.Failed = reason, &now
		if _, err := h.store(ctx, owner, c, &out.State, false); err != nil {
			conflict(w)
			return
		}
		send(w, map[string]bool{"stopped": true})
		return
	}
	pending := job
	pending.procedure.Plan = result.Plan
	changes, err := out.importReading(pending.procedure, result)
	if err != nil {
		bad(w, 422, err.Error())
		return
	}
	pending.result = result
	pending.token = uuid.NewString()
	pending.until = time.Now().Add(5 * time.Minute)
	if !h.browser.jobs.CompareAndSwap(key, &job, &pending) {
		conflict(w)
		return
	}
	token := pending.token
	time.AfterFunc(5*time.Minute, func() { h.browser.expire(key, token) })
	send(w, map[string]any{"review": token, "reading": result, "changes": changes})
}
