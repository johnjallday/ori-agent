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
	ID     string      `json:"id"`
	Parent string      `json:"parent"`
	Name   string      `json:"name"`
	Plan   readingPlan `json:"plan"`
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
	vault, scope, token string
	teaching            bool
	revision, version   int64
	cancel              context.CancelFunc
	until               time.Time
	procedure           browserProcedure
	result              observation
}

func (s *browserService) stop(key string) {
	if value, ok := s.jobs.LoadAndDelete(key); ok {
		value.(*browserJob).cancel()
	}
}

func (s *browserService) lock(vault string) {
	s.jobs.Range(func(key, value any) bool {
		job := value.(*browserJob)
		if vault == "" || job.vault == vault {
			s.stop(key.(string))
		}
		return true
	})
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

func (h *Handler) browserRequest(w http.ResponseWriter, r *http.Request, owner string, ws *workspace.Workspace, c command, out *response) {
	if c.surface == "" || c.Scope == "" || out.Active == nil {
		bad(w, 403, "Open the private browser controls in Overview")
		return
	}
	key := sourceKey([]string{owner, ws.ID, c.Vault})
	site, name := out.browserTarget(c.Parent)
	ctx := r.Context()
	switch c.Mode {
	case "teach", "read":
		teaching := c.Mode == "teach"
		p := out.Browser
		if site == "" || teaching && (p != nil || c.ID != "") || !teaching && (p == nil || p.ID != c.ID || p.Parent != c.Parent || p.Name != name || p.Plan.Site != site) {
			bad(w, 422, "Choose a supported destination and check your saved instructions first")
			return
		}
		plan := readingPlan{Site: site, Fields: []string{}}
		if !teaching {
			plan = p.Plan
		}
		launch, cancel := context.WithTimeout(ctx, 3*time.Minute)
		defer cancel()
		job := &browserJob{vault: c.Vault, scope: c.Scope, revision: c.Revision, version: ws.Version, cancel: cancel, teaching: teaching}
		if !h.browser.reserve(key, job) {
			bad(w, 422, "Finish or discard the current browser review first")
			return
		}
		defer h.browser.jobs.CompareAndDelete(key, job)
		if h.check(launch, owner, c, false) != nil {
			conflict(w)
			return
		}
		result := h.browser.run(launch, plan)
		current, err := h.resolve(ctx, owner, ws.ID, false)
		if launch.Err() != nil || err != nil || current.Version != ws.Version || !current.CreatedAt.Equal(ws.CreatedAt) || h.check(ctx, owner, c, false) != nil {
			conflict(w)
			return
		}
		if !result.matches(plan) {
			bad(w, 422, "Browser closed or page unsupported. Nothing saved")
			return
		}
		pending := *job
		if teaching {
			pending.procedure = browserProcedure{ID: uuid.NewString(), Parent: c.Parent, Name: name, Plan: result.Plan}
		} else {
			pending.procedure = *p
		}
		changes, err := out.importReading(pending.procedure, result)
		if err != nil {
			bad(w, 422, err.Error())
			return
		}
		pending.result = result
		pending.token = uuid.NewString()
		pending.until = time.Now().Add(5 * time.Minute)
		if !h.browser.jobs.CompareAndSwap(key, job, &pending) {
			conflict(w)
			return
		}
		token := pending.token
		time.AfterFunc(5*time.Minute, func() { h.browser.expire(key, token) })
		send(w, map[string]any{"review": token, "reading": result, "changes": changes})
	case "discard", "keep", "keep-import", "import":
		value, ok := h.browser.jobs.Load(key)
		if !ok {
			conflict(w)
			return
		}
		job := value.(*browserJob)
		if job.teaching && (c.Mode == "import" || c.ID != "" || out.Browser != nil) ||
			!job.teaching && (c.Mode != "import" && c.Mode != "discard" || out.Browser == nil || out.Browser.ID != c.ID || job.procedure.ID != c.ID) ||
			c.Review == "" || job.token != c.Review || job.scope != c.Scope || job.revision != c.Revision || job.version != ws.Version ||
			time.Now().After(job.until) || job.procedure.Parent != c.Parent || job.procedure.Name != name || job.procedure.Plan.Site != site ||
			!h.browser.jobs.CompareAndDelete(key, job) {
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
			out.Calculated = nil
		}
		out.Browser = &job.procedure
		h.commitReview(ctx, w, owner, ws, c, *out)
	default:
		bad(w, 400, "Unsupported browser operation")
	}
}
