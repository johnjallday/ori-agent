package workspaceapp

import (
	"context"
	"slices"
	"strings"
	"time"
)

const bridgeSource = "SimpleFIN Bridge"

// Reserve a read before contacting Bridge. This invalidates every older
// preview and temporarily removes the credential. If a crash or lock prevents
// recording a rejection, the next owner must reconnect, never retry blindly.
func (s *sourceSession) refresh(ctx context.Context, state State) (sourceReply, bool) {
	now := time.Now().UTC()
	g := &s.grant
	if g.Access == "" || len(g.Bindings) == 0 {
		return sourceReply{}, false
	}
	var ids []string
	for i := range g.Bindings {
		b := &g.Bindings[i]
		if !slices.ContainsFunc(state.Setup.Accounts, func(a account) bool { return a.ID == b.Health.Parent }) {
			return sourceReply{}, false
		}
		ids = append(ids, b.Account)
		b.Health.LastTry = &now
		b.Health.Gap = interrupted
	}
	access := g.Access
	g.Attempts = slices.DeleteFunc(g.Attempts, func(t time.Time) bool { return t.Before(now.Add(-24 * time.Hour)) })
	if len(g.Attempts) >= 24 {
		for i := range g.Bindings {
			g.Bindings[i].Health.Gap = limited
		}
		ok := s.save(ctx)
		return s.status(), ok
	}
	g.Attempts = append(g.Attempts, now)
	g.Status = "Unfinished refresh. Reconnect before reading again."
	g.Access = ""
	if !s.save(ctx) || !s.current(ctx) {
		return sourceReply{}, false
	}
	set, problem := s.h.feeds.client.accounts(ctx, access, ids, now)
	if problem == revoked {
		g.Status = revoked
	} else {
		g.Access = access
		g.Status = "Connected"
	}
	var rows []feedRow
	for i := range g.Bindings {
		b := &g.Bindings[i]
		b.Health.Gap = problem
		if problem == "" {
			rows = append(rows, b.observe(set, now, 750-len(rows))...)
		}
	}
	// A cancelled browser request is not permission to forget a 403. The
	// Vault still enforces the original unlock epoch independently.
	finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	if !s.save(finish) || !s.current(ctx) {
		return sourceReply{}, false
	}
	reply := s.status()
	if len(rows) > 0 {
		state.describeFeed(rows)
		reply.Review = s.stage(ctx, "feed", rows)
		if reply.Review == "" {
			return sourceReply{}, false
		}
		reply.Rows = rows
	}
	return reply, true
}

func (b *sourceBinding) observe(set bridgeSet, now time.Time, limit int) []feedRow {
	h := &b.Health
	if h.Gap = set.gap(b.Connection, b.Account); h.Gap != "" {
		return nil
	}
	var a *bridgeAccount
	for i := range set.Accounts {
		x := &set.Accounts[i]
		if x.ID == b.Account && x.Connection == b.Connection {
			if a != nil {
				h.Gap = "Ambiguous account identity. Check Bridge."
				return nil
			}
			a = x
		}
	}
	matching := 0
	for _, c := range set.Connections {
		if c.ID == b.Connection {
			matching++
		}
	}
	if a == nil || a.Currency != "USD" || matching != 1 {
		h.Gap = unavailable
		return nil
	}
	if _, ok := feedCents(a.Balance); !ok || a.AsOf <= 0 || a.AsOf > now.Add(24*time.Hour).Unix() || a.AsOf < h.AsOf {
		h.Gap = "Missing or older feed balance or timestamp."
	} else {
		h.Balance, h.AsOf = a.Balance, a.AsOf
	}
	if a.Transactions == nil {
		h.Gap = "Missing transaction list. Coverage unknown."
		return nil
	}
	counts := map[string]int{}
	for _, tx := range a.Transactions {
		counts[tx.ID]++
	}
	var rows []feedRow
	for _, tx := range a.Transactions {
		if len(rows) >= limit {
			h.Gap = "Preview limit reached. Use file import for missing rows."
			break
		}
		when := tx.Posted
		pending := tx.Pending || when == 0
		if pending && tx.Transacted > 0 {
			when = tx.Transacted
		}
		n, ok := feedCents(tx.Amount)
		if !ok || !feedText(tx.ID, 256) || counts[tx.ID] != 1 || !feedText(tx.Description, 80) || when <= 0 || when > now.Add(24*time.Hour).Unix() {
			h.Gap = "Partial results. Missing, invalid or repeated transaction details."
			continue
		}
		// No provider references in general records or forms. The key is
		// stable across reconnects and scoped to a single provider login.
		ref := "sf-" + sourceKey([]string{b.Connection, b.Account, tx.ID})[:32]
		c := Charge{Ref: ref, Merchant: tx.Description, Date: time.Unix(when, 0).UTC().Format(time.DateOnly), Cents: n, Pending: pending}
		row := feedRow{Parent: h.Parent, Charge: c}
		if !strings.HasPrefix(tx.Amount, "-") || n == 0 || nonPurchase.MatchString(c.Merchant) {
			row.Skip = true
			row.Label = "Credit, payment or non-purchase · observation only"
		}
		rows = append(rows, row)
	}
	if h.Gap == "" {
		h.LastGood = &now
	}
	return rows
}

func feedCents(amount string) (int64, bool) {
	v := strings.TrimPrefix(amount, "-")
	if len(v) > 32 || strings.HasSuffix(v, ".") || strings.HasPrefix(v, "-") {
		return 0, false
	}
	if strings.Contains(v, ".") {
		v = strings.TrimSuffix(strings.TrimRight(v, "0"), ".")
	}
	return cents(v)
}
