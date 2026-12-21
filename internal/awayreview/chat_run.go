package awayreview

import (
	"context"
	"time"
)

// Accept only folders from this card's last owner review, never a proof
// obtained from manual Scan files or an earlier run. The normal scanner then
// re-resolves each proof, checks depth and refuses to preempt another review.
func (s *Service) startChat(ctx context.Context, p *chatScan, r ChatRequest, confirmed time.Time) (ChatView, error) {
	a := p.start
	if p.run != "" || a.token == "" || r.Approval != a.token {
		return ChatView{}, ErrChanged
	}
	p.start = scanApproval{}
	if !time.Now().Before(a.expires) || r.Criteria == nil || !s.currentChat(ctx, p) {
		return ChatView{}, ErrChanged
	}
	for _, sel := range r.Selected {
		if sel.Proof == "" || p.offers[sel.Key] != sel.Proof {
			return ChatView{}, ErrChanged
		}
	}
	v, err := s.doLocked(ctx, p.owner, Request{Action: "scan", Revision: a.binding, Criteria: r.Criteria, Selected: r.Selected}, confirmed)
	if err != nil {
		return ChatView{}, err
	}
	p.run = v.Review
	p.offers = nil
	p.expires = time.Now().Add(24 * time.Hour)
	return ChatView{Question: p.question, View: &v}, nil
}

// The owner navigates by conversation + reply. Neither a client-provided run
// ID nor the last scan in history can redirect a request's report.
func (s *Service) chatReport(ctx context.Context, p *chatScan, r ChatRequest) (ChatView, error) {
	var v View
	var err error
	switch r.Action {
	case "report":
		live, e := s.load(ctx, p.owner)
		if e != nil {
			return ChatView{}, e
		}
		if live.ID == p.run && live.State != "complete" {
			v, err = s.doLocked(ctx, p.owner, Request{Action: "scan-options"}, time.Now())
		}
		if v.Review != p.run || v.State == "complete" {
			v, err = s.doLocked(ctx, p.owner, Request{Action: "scan-report", Review: p.run, MatchOffset: r.Offset}, time.Now())
			v.History = nil
			v.State, v.Reason = "", ""
		}
	case "inspect":
		v, err = s.doLocked(ctx, p.owner, Request{Action: "scan-inspect", Review: p.run, Citation: r.Citation}, time.Now())
	default:
		return ChatView{}, ErrChanged
	}
	// History temporarily releases the command lock. Check the requester again
	// before publishing, including after a slow filesystem validation.
	if err != nil || !s.currentChat(ctx, p) {
		return ChatView{}, ErrChanged
	}
	return ChatView{Question: p.question, View: &v, Shared: p.delivery.shared}, nil
}
