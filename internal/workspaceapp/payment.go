package workspaceapp

import (
	"errors"
	"slices"
	"strings"
	"time"
)

// Reports are owner observations, not adapter proof. A reference can identify
// the same payment in both histories, but even a matching report grants no
// authority to post, reverse or change the amount of an issuer event.
type paymentReport struct {
	Date   string `json:"date"`
	Status string `json:"status"`
	Cents  int64  `json:"cents"`
	Ref    string `json:"ref,omitempty"`
}

var errPayment = errors.New("choose a card statement, scheduled or reported, a valid date and a positive amount. This only records history")

func (s *State) reportPayment(c command) error {
	v := c.Values
	amount, ok := cents(v["amount"])
	p := paymentReport{Date: v["date"], Status: v["status"], Cents: amount, Ref: strings.TrimSpace(v["ref"])}
	_, err := time.Parse(time.DateOnly, p.Date)
	if s.Active == nil || !s.Active.Statements || c.ID != "" || c.Collection != "" || !ok || amount <= 0 || err != nil || len(p.Ref) > 80 || (p.Status != "reported" && p.Status != "scheduled") {
		return errPayment
	}
	for key := range v {
		if key != "amount" && key != "date" && key != "status" && key != "ref" {
			return errPayment
		}
	}
	for i := range s.Records {
		r := &s.Records[i]
		if r.ID != c.Parent || r.Deposit || r.Evidence == nil || r.Values["Balance"] == "" {
			continue
		}
		for _, old := range r.Evidence.Reports {
			if old == p || p.Ref != "" && old.Ref == p.Ref && old.Status == p.Status {
				return errors.New("already recorded. For a distinct payment, enter a different reference")
			}
		}
		if len(r.Evidence.Reports) >= 500 {
			return errPayment
		}
		for _, issuer := range r.Evidence.Payments {
			r.checkAmounts(p, issuer)
		}
		r.Evidence.Reports = append(r.Evidence.Reports, p)
		r.Updated = time.Now().UTC()
		return nil
	}
	return errPayment
}

// Only reached for a signed supervised import. The statement is the account
// and cycle boundary. Retain every transition, not just the last snapshot.
func (r *Record) observePayment(p Payment) error {
	if p.Ref == "" || p.Period != r.Values["Period"] || p.Cents <= 0 || !slices.Contains([]string{"scheduled", "posted", "reversed"}, p.Status) {
		return errStatement
	}
	posted := false
	for _, old := range r.Evidence.Payments {
		if old.Ref != p.Ref {
			continue
		}
		if old.Cents != p.Cents || old.Period != "" && old.Period != p.Period {
			return errors.New("conflicting payment evidence. Check the issuer reference, amount and cycle")
		}
		if old.Status == p.Status || old.Status == "reversed" || old.Status == "posted" && p.Status == "scheduled" {
			return nil
		}
		posted = posted || old.Status == "posted"
	}
	if p.Status == "reversed" && !posted {
		return errors.New("a reversal needs the original issuer posting on this statement")
	}
	for _, report := range r.Evidence.Reports {
		r.checkAmounts(report, p)
	}
	r.Evidence.Payments = append(r.Evidence.Payments, p)
	r.reopen()
	return nil
}

func (r Record) checkAmounts(report paymentReport, issuer Payment) {
	if report.Ref != "" && report.Ref == issuer.Ref && report.Cents != issuer.Cents {
		r.conflict("Conflicting amounts · " + report.Ref + " · use issuer " + money(issuer.Cents) + ", not owner " + money(report.Cents))
	}
}

func (r Record) paymentHistory() []string {
	var lines []string
	for _, p := range r.Evidence.Reports {
		line := "Owner · " + p.Status + " · " + p.Date + " · " + money(p.Cents)
		if p.Ref != "" {
			line += " · " + p.Ref
			for _, issuer := range r.Evidence.Payments {
				if issuer.Ref == p.Ref && issuer.Cents == p.Cents && issuer.Status == "posted" {
					line += " · Matches issuer reference"
				}
			}
		}
		lines = append(lines, line+" · Not proof of posting")
	}
	for _, p := range r.Evidence.Payments {
		lines = append(lines, "Issuer · "+p.Ref+" · "+p.Status+" · "+money(p.Cents))
	}
	return lines
}
