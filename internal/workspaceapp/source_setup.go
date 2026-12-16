package workspaceapp

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
)

// Exactly one outstanding review per private app. A new review supersedes
// the old one, even in a different tab. Only the random handle goes back.
func (s *sourceSession) stage(ctx context.Context, kind string, v any) string {
	id := uuid.NewString()
	data, err := json.Marshal(v)
	if err != nil || len(data) > 2<<20 {
		return ""
	}
	scope := s.h.frameMAC(kind, s.receipt(), id)
	b, err := s.h.Vault.WorkspaceSourceReview(ctx, s.c.Vault, scope, data, false)
	if err != nil {
		return ""
	}
	const ttl = 10 * time.Minute
	entry := &sealedReview{s.c.Vault, b, time.Now().Add(ttl)}
	reviews := &s.h.feeds.reviews
	// The timer must not capture the request, grant or sealed payload. A
	// cancelled or superseded review can then be released immediately.
	key, until := s.key, entry.until
	reviews.Store(key, entry)
	time.AfterFunc(ttl, func() {
		if current, ok := reviews.Load(key); ok && current.(*sealedReview).until.Equal(until) {
			reviews.CompareAndDelete(key, current)
		}
	})
	return id
}

func (s *sourceSession) recall(ctx context.Context, kind string, v any) bool {
	item, ok := s.h.feeds.reviews.Load(s.key)
	if !ok {
		return false
	}
	review := item.(*sealedReview)
	if time.Now().After(review.until) {
		return false
	}
	scope := s.h.frameMAC(kind, s.receipt(), s.c.Source.Review)
	data, err := s.h.Vault.WorkspaceSourceReview(ctx, s.c.Vault, scope, review.data, true)
	return err == nil && json.Unmarshal(data, v) == nil
}

func (s *sourceSession) save(ctx context.Context) bool {
	data, err := json.Marshal(s.grant)
	if err != nil {
		return false
	}
	_, n, err := s.h.Vault.WorkspaceSource(ctx, s.c.Vault, s.owner, s.c.Workspace, s.incarnation, s.revision, data)
	if err != nil {
		return false
	}
	s.revision = n
	s.h.feeds.reviews.Delete(s.key)
	return true
}

// Reject rather than truncate ambiguous labels. Never interpret provider
// URLs, markup, currencies or instructions. Names are display data only.
func feedText(s string, limit int) bool {
	return len(s) <= limit && strings.TrimSpace(s) != "" && !strings.Contains(s, "://") && !strings.Contains(s, "aHR0cHM6Ly9") && strings.IndexFunc(s, func(r rune) bool { return !unicode.IsPrint(r) }) < 0
}

type sourceOption struct {
	Name    string `json:"name"`
	Problem string `json:"problem,omitempty"`
}

func (s *sourceSession) discover(ctx context.Context) (sourceReply, string) {
	access, problem := s.h.feeds.client.claim(ctx, s.c.Source.Token)
	if problem != "" {
		return sourceReply{}, problem
	}
	if !s.current(ctx) {
		return sourceReply{}, claimFailed
	}
	now := time.Now().UTC()
	set, problem := s.h.feeds.client.accounts(ctx, access, nil, now)
	if problem != "" {
		return sourceReply{}, problem + " Disable this new grant at Bridge."
	}
	if len(set.Accounts) == 0 || len(set.Accounts) > 400 {
		return sourceReply{}, "No supported account list. Disable this grant at Bridge."
	}
	reply := s.status()
	candidate := sourceGrant{Access: access, Status: "Connected", Attempts: []time.Time{now}}
	names := map[string]string{}
	for _, c := range set.Connections {
		if _, duplicate := names[c.ID]; duplicate || !feedText(c.Name, 120) {
			names[c.ID] = ""
		} else {
			names[c.ID] = c.Name
		}
	}
	counts := map[[2]string]int{}
	labels := map[string]int{}
	for _, a := range set.Accounts {
		counts[[2]string{a.Connection, a.ID}]++
		labels[names[a.Connection]+" · "+a.Name]++
	}
	for _, a := range set.Accounts {
		o := sourceOption{Name: names[a.Connection] + " · " + a.Name}
		switch {
		case !feedText(a.Name, 120) || !feedText(a.Connection, 256) || !feedText(a.ID, 256) || names[a.Connection] == "":
			o.Name, o.Problem = "Unavailable account", "Missing account or institution details"
		case counts[[2]string{a.Connection, a.ID}] != 1 || labels[o.Name] != 1:
			o.Problem = "Ambiguous account. Check names and identity at Bridge."
		case a.Currency != "USD":
			o.Problem = "Unsupported currency · USD only"
		default:
			o.Problem = set.gap(a.Connection, a.ID)
		}
		var b sourceBinding
		if o.Problem == "" {
			b = sourceBinding{a.Connection, a.ID, sourceHealth{Name: o.Name}}
		}
		candidate.Bindings = append(candidate.Bindings, b)
		reply.Options = append(reply.Options, o)
	}
	if !s.current(ctx) {
		return sourceReply{}, claimFailed
	}
	reply.Review = s.stage(ctx, "setup", candidate)
	if reply.Review == "" {
		return sourceReply{}, claimFailed
	}
	return reply, ""
}

func (s *sourceSession) bind(ctx context.Context, accounts []account) bool {
	var candidate sourceGrant
	if !s.recall(ctx, "setup", &candidate) || len(s.c.Source.Parents) != len(candidate.Bindings) {
		return false
	}
	seen := map[string]bool{}
	var selected []sourceBinding
	for i, parent := range s.c.Source.Parents {
		if parent == "" {
			continue
		}
		b := candidate.Bindings[i]
		if b.Account == "" || seen[parent] || !slices.ContainsFunc(accounts, func(a account) bool { return a.ID == parent }) {
			return false
		}
		seen[parent] = true
		b.Health.Parent = parent
		for _, old := range s.grant.Bindings {
			if old.Health.Parent == parent && old.Account == b.Account && old.Connection == b.Connection {
				name := b.Health.Name
				b.Health = old.Health
				b.Health.Name = name
				b.Health.Gap = "Reconnected. Refresh to verify current coverage."
			}
		}
		selected = append(selected, b)
	}
	if len(selected) == 0 {
		return false
	}
	candidate.Bindings = selected
	s.grant = candidate
	return s.save(ctx)
}
