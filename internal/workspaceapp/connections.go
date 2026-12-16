package workspaceapp

import (
	"context"
	"crypto/hmac"
	"encoding/json"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// Only authenticated, owner-initiated Overview requests reach this service.
// Do not embed a grant or a review in State: the scheduler reads State too.
type sourceService struct {
	client  bridge
	busy    sync.Map // Vault/owner/workspace -> activeSource
	reviews sync.Map // same key -> *sealedReview
}
type activeSource struct {
	vault  string
	cancel context.CancelFunc
}
type sealedReview struct {
	vault string
	data  []byte
	until time.Time
}

func (s *sourceService) lock(vault string) {
	s.busy.Range(func(_, value any) bool {
		r := value.(activeSource)
		if vault == "" || vault == r.vault {
			r.cancel()
		}
		return true
	})
	s.reviews.Range(func(key, value any) bool {
		if vault == "" || vault == value.(*sealedReview).vault {
			s.reviews.CompareAndDelete(key, value)
		}
		return true
	})
}

type sourceGrant struct {
	Access   string          `json:"access,omitempty"`
	Bindings []sourceBinding `json:"bindings,omitempty"`
	Status   string          `json:"status"`
	Attempts []time.Time     `json:"attempts,omitempty"`
}
type sourceBinding struct {
	Connection string       `json:"connection"`
	Account    string       `json:"account"`
	Health     sourceHealth `json:"health"`
}
type sourceHealth struct {
	Parent   string     `json:"parent"`
	Name     string     `json:"name"`
	LastGood *time.Time `json:"last_good,omitempty"`
	LastTry  *time.Time `json:"last_try,omitempty"`
	Gap      string     `json:"gap,omitempty"`
	Balance  string     `json:"balance,omitempty"`
	AsOf     int64      `json:"as_of,omitempty"`
}

type sourceRequest struct {
	Receipt string       `json:"receipt"`
	Token   string       `json:"token,omitempty"`
	Review  string       `json:"review,omitempty"`
	Parents []string     `json:"parents,omitempty"`
	Choices []feedChoice `json:"choices,omitempty"`
}
type sourceReply struct {
	Rows      []feedRow      `json:"rows,omitempty"`
	Simulated bool           `json:"simulated,omitempty"`
	Review    string         `json:"review,omitempty"`
	Options   []sourceOption `json:"options,omitempty"`
	Receipt   string         `json:"receipt"`
	Status    string         `json:"status"`
	Accounts  []sourceHealth `json:"accounts,omitempty"`
	Attempts  []time.Time    `json:"attempts,omitempty"`
}
type sourceSession struct {
	h                       *Handler
	owner, key, incarnation string
	version                 int64
	c                       command
	grant                   sourceGrant
	revision                int64
}

func (s *sourceSession) receipt() string {
	return s.h.frameMAC("workspace-source/v1", s.c.Scope, strconv.FormatInt(s.version, 10), strconv.FormatInt(s.c.Revision, 10), strconv.FormatInt(s.revision, 10))
}
func (s *sourceSession) status() sourceReply {
	reply := sourceReply{Simulated: s.h.feeds.client.transport != nil, Receipt: s.receipt(), Status: s.grant.Status, Attempts: s.grant.Attempts}
	for _, b := range s.grant.Bindings {
		reply.Accounts = append(reply.Accounts, b.Health)
	}
	return reply
}
func (s *sourceSession) current(ctx context.Context) bool {
	ws, err := s.h.resolve(ctx, s.owner, s.c.Workspace, false)
	return err == nil && ws.Version == s.version && ws.CreatedAt.UTC().Format(time.RFC3339Nano) == s.incarnation && s.h.check(ctx, s.owner, s.c, false) == nil
}

func (h *Handler) connection(w http.ResponseWriter, r *http.Request, owner string, ws *workspace.Workspace, c command, out *response) {
	if c.surface == "" || c.Scope == "" || c.Source == nil || out.Active == nil || !out.Active.Statements || out.Setup == nil {
		bad(w, 403, "Open private account controls in Overview")
		return
	}
	s := sourceSession{h: h, owner: owner, c: c, version: ws.Version, incarnation: ws.CreatedAt.UTC().Format(time.RFC3339Nano), key: sourceKey([]string{owner, ws.ID, c.Vault})}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	if _, busy := h.feeds.busy.LoadOrStore(s.key, activeSource{c.Vault, cancel}); busy {
		bad(w, 422, "Finish the current source review first")
		return
	}
	defer h.feeds.busy.Delete(s.key)
	data, n, err := h.Vault.WorkspaceSource(ctx, c.Vault, owner, ws.ID, s.incarnation, 0, nil)
	s.revision = n
	if err != nil || n > 0 && json.Unmarshal(data, &s.grant) != nil {
		bad(w, 423, "Unlock the Vault and reopen the workspace")
		return
	}
	if c.Mode == "status" {
		send(w, s.status())
		return
	}
	if !hmac.Equal([]byte(s.receipt()), []byte(c.Source.Receipt)) || !s.current(ctx) {
		conflict(w)
		return
	}
	switch c.Mode {
	case "disconnect":
		s.grant = sourceGrant{Status: disconnected}
		if !s.save(ctx) {
			conflict(w)
			return
		}
	case "review-removal", "cancel-removal", "remove-feed":
		if s.grant.Status != disconnected {
			conflict(w)
			return
		}
		if c.Mode == "review-removal" {
			lines := out.removeFeed()
			review := s.stage(ctx, "removal", true)
			if review == "" {
				conflict(w)
				return
			}
			send(w, map[string]any{"review": review, "changes": lines})
			return
		}
		if !s.recall(ctx, "removal", new(bool)) {
			conflict(w)
			return
		}
		h.feeds.reviews.Delete(s.key)
		if c.Mode == "cancel-removal" {
			break
		}
		if len(out.removeFeed()) == 0 {
			conflict(w)
			return
		}
		out.Calculated = nil
		h.commitReview(ctx, w, owner, ws, c, *out)
		return
	case "refresh":
		reply, ok := s.refresh(ctx, out.State)
		if !ok {
			conflict(w)
			return
		}
		send(w, reply)
		return
	case "decline", "check-feed", "import-feed":
		var rows []feedRow
		if s.grant.Access == "" || !s.recall(ctx, "feed", &rows) {
			conflict(w)
			return
		}
		if c.Mode == "decline" {
			h.feeds.reviews.Delete(s.key)
			break
		}
		data, _ := json.Marshal(c.Source)
		receipt := h.frameMAC("confirm-feed", s.receipt(), string(data))
		if c.Mode == "import-feed" && !hmac.Equal([]byte(receipt), []byte(c.Review)) {
			conflict(w)
			return
		}
		changes, err := out.importFeed(rows, c.Source.Choices)
		if err != nil {
			bad(w, 422, err.Error())
			return
		}
		if c.Mode == "check-feed" {
			send(w, map[string]any{"review": receipt, "changes": changes})
			return
		}
		h.feeds.reviews.Delete(s.key)
		out.Calculated = nil
		h.commitReview(ctx, w, owner, ws, c, *out)
		return
	case "discover":
		if len(out.Setup.Accounts) == 0 || s.grant.Access != "" {
			bad(w, 422, "Configure local accounts and disconnect any current grant first")
			return
		}
		reply, problem := s.discover(ctx)
		if problem != "" {
			bad(w, 422, problem)
			return
		}
		send(w, reply)
		return
	case "bind":
		if !s.bind(ctx, out.Setup.Accounts) {
			bad(w, 422, "Review setup again. Choose distinct supported accounts and destinations within ten minutes")
			return
		}
	case "cancel-setup":
		if !s.recall(ctx, "setup", &sourceGrant{}) {
			conflict(w)
			return
		}
		h.feeds.reviews.Delete(s.key)
	default:
		bad(w, 400, "Unsupported connection operation")
		return
	}
	send(w, s.status())
}
