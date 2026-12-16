package workspaceapp

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A link records the owner's identity decision, not a second purchase. Keep
// the last provider observation separate from a corrected or file-backed row.
type feedLink struct {
	Ref    string `json:"ref,omitempty"`
	Manual string `json:"manual,omitempty"`
	Seen   Charge `json:"seen"`
}
type feedMatch struct {
	Period string `json:"period"`
	Ref    string `json:"ref,omitempty"`
	Manual string `json:"manual,omitempty"`
	Label  string `json:"label"`
}
type feedRow struct {
	Similar bool        `json:"similar,omitempty"`
	Parent  string      `json:"parent"`
	Charge  Charge      `json:"charge"`
	Label   string      `json:"label"`
	Matches []feedMatch `json:"matches,omitempty"`
	Known   bool        `json:"known,omitempty"`
	Skip    bool        `json:"skip,omitempty"`
}
type feedChoice struct {
	Row    int    `json:"row"`
	Period string `json:"period"`
	Match  string `json:"match"`
}

func overlaps(a, b Charge) bool {
	if a.Date == b.Date && a.Cents == b.Cents {
		return true
	}
	if !strings.EqualFold(a.Merchant, b.Merchant) || a.Cents != b.Cents && !a.Pending && !b.Pending {
		return false
	}
	x, _ := time.Parse(time.DateOnly, a.Date)
	y, _ := time.Parse(time.DateOnly, b.Date)
	return x.Sub(y).Abs() <= 7*24*time.Hour
}
func feedDescription(c Charge) string {
	state := "posted"
	if c.Pending {
		state = "pending"
	}
	return fmt.Sprintf("%s · %s · $%s · %s", c.Date, c.Merchant, money(c.Cents), state)
}

func (s State) describeFeed(rows []feedRow) {
	// Reconnecting a grant to a different destination cannot silently
	// import a second copy of a transaction already assigned elsewhere.
	bound := map[string]string{}
	for _, r := range s.Records {
		if r.Evidence != nil {
			for key := range r.Evidence.Feed {
				bound[key] = r.Parent
			}
		}
	}
	for i := range rows {
		row := &rows[i]
		if row.Skip {
			continue
		}
		c := row.Charge
		if parent := bound[c.Ref]; parent != "" && parent != row.Parent {
			row.Skip, row.Label = true, "Already saved to a different workspace account. Verify the connection."
			continue
		}
		row.Label = "New purchase"
		for _, r := range s.Records {
			if r.Parent != row.Parent || r.Evidence == nil {
				continue
			}
			period := r.Values["Period"]
			if link, ok := r.Evidence.Feed[c.Ref]; ok {
				row.Known = true
				row.Matches = []feedMatch{{period, link.Ref, link.Manual, "Saved · " + feedDescription(link.Seen)}}
				switch {
				case c == link.Seen || !link.Seen.Pending && c.Pending:
					row.Label, row.Skip = "Already saved", true
				case link.Seen.Pending && !c.Pending:
					row.Label = "Pending → posted"
				default:
					row.Label = "Changed transaction"
				}
				break
			}
			// Bound candidate expansion for large, repetitive statements.
			if len(row.Matches) > 12 {
				continue
			}
			for _, old := range r.Evidence.Charges {
				if len(row.Matches) > 12 {
					break
				}
				if overlaps(c, old) {
					row.Matches = append(row.Matches, feedMatch{Period: period, Ref: old.Ref, Label: period + " · " + old.Ref + " · " + feedDescription(old)})
				}
			}
			for _, m := range r.Manual {
				if len(row.Matches) > 12 {
					break
				}
				old := Charge{Date: m.Date, Cents: m.Cents, Merchant: m.Merchant}
				if overlaps(c, old) {
					row.Matches = append(row.Matches, feedMatch{Period: period, Manual: m.ID, Label: period + " · Keep manual · " + feedDescription(old)})
				}
			}
		}
		if row.Known {
			continue
		}
		if len(row.Matches) > 12 {
			row.Skip, row.Matches, row.Label = true, nil, "Too many potential matches. Review this purchase manually."
			continue
		}
		if len(row.Matches) > 0 {
			row.Label = "Possible duplicate · match or mark distinct"
		}
		for j, other := range rows {
			if i != j && row.Parent == other.Parent && overlaps(c, other.Charge) {
				row.Similar = true
				row.Label = "Similar rows in this read · select only distinct purchases"
				break
			}
		}
	}
}

var errFeedSelection = errors.New("choose distinct purchases and confirm each statement month or existing match")

// Apply to a disposable decode first; repeat against the identical Vault
// revision on confirmation. Never use a transaction date to pick a cycle.
func (s *State) importFeed(rows []feedRow, choices []feedChoice) ([]string, error) {
	if len(choices) == 0 || len(choices) > maxFileRows {
		return nil, errFeedSelection
	}
	var changes []string
	seen := map[int]bool{}
	targets := map[[3]string]bool{}
	for _, pick := range choices {
		if pick.Row < 0 || pick.Row >= len(rows) || seen[pick.Row] || rows[pick.Row].Skip {
			return nil, errFeedSelection
		}
		seen[pick.Row] = true
		row := rows[pick.Row]
		c := row.Charge
		match := feedMatch{Period: pick.Period, Ref: c.Ref}
		if pick.Match != "new" {
			i, err := strconv.Atoi(pick.Match)
			if err != nil || i < 0 || i >= len(row.Matches) || pick.Period != row.Matches[i].Period {
				return nil, errFeedSelection
			}
			match = row.Matches[i]
		} else if row.Known {
			return nil, errFeedSelection
		}
		r, err := s.feedStatement(row.Parent, match.Period)
		if err != nil {
			return nil, err
		}
		target := [3]string{r.ID, match.Ref, match.Manual}
		if targets[target] {
			return nil, errFeedSelection
		}
		targets[target] = true
		label, err := s.applyObservation(r, c, match, pick.Match == "new", row.Known)
		if err != nil {
			return nil, err
		}
		changes = append(changes, fmt.Sprintf("%s · %s → %s · %s · %s", bridgeSource, feedDescription(c), r.Values["Account"], match.Period, label))
	}
	return changes, nil
}

func (s *State) feedStatement(parent, period string) (*Record, error) {
	if _, err := time.Parse("2006-01", period); err != nil || parent == "" {
		return nil, errFeedSelection
	}
	for i := range s.Records {
		r := &s.Records[i]
		if r.Parent == parent && r.Values["Period"] == period && r.Evidence != nil {
			return r, nil
		}
	}
	// The owner supplied this cycle. Create only a partial local record,
	// editable through the existing statement form, with no issuer fields.
	v := map[string]string{"Account": "", "Period": period, "Balance": ""}
	for _, a := range s.Setup.Accounts {
		if a.ID == parent && a.Kind == "Credit cards" {
			v["Minimum"], v["Due date"] = "", ""
		}
	}
	if err := s.manualStatement(command{Parent: parent, Values: v}); err != nil {
		return nil, err
	}
	return &s.Records[len(s.Records)-1], nil
}

func (s *State) applyObservation(r *Record, c Charge, m feedMatch, add, known bool) (string, error) {
	e := r.Evidence
	event := sourceEvent{Source: bridgeSource, Coverage: "Selected transaction only · not statement evidence", Partial: true}
	label := ""
	if m.Manual != "" {
		if !slices.ContainsFunc(r.Manual, func(x manualExpense) bool { return x.ID == m.Manual }) {
			return "", errFeedSelection
		}
		label = "Keep manual purchase, no additional charge"
	} else {
		at := slices.IndexFunc(e.Charges, func(x Charge) bool { return x.Ref == m.Ref })
		switch {
		case add:
			if at >= 0 {
				return "", errFeedSelection
			}
			if _, err := r.mergePurchases([]Charge{c}, &event, false); err != nil {
				return "", err
			}
			label = "Add purchase; statement coverage incomplete"
		case at < 0:
			return "", errFeedSelection
		default:
			old := e.Charges[at]
			label = "Match " + m.Ref + " · keep saved details"
			if e.Origins[m.Ref] == bridgeSource && (known || old.Pending && !c.Pending) && (old.Pending || !c.Pending) {
				next := c
				next.Ref = old.Ref
				// Aliases and category/recurrence rules target the original
				// merchant. Never silently re-key them to a new description.
				if old.Merchant != next.Merchant && (e.Corrections[old.Ref] != "" || slices.ContainsFunc(s.Rules, func(p preference) bool { return p.Match == old.Merchant })) {
					next.Merchant = old.Merchant
				}
				e.Charges[at] = next
				e.IssuerComplete = false
				r.reopen()
				label = "Update " + m.Ref + " → " + feedDescription(next) + " · preserve corrections"
			} else if old.Pending && !c.Pending && old.Cents == c.Cents && strings.EqualFold(old.Merchant, c.Merchant) {
				next := c
				next.Ref = old.Ref
				e.Charges[at] = next
				if e.Origins[old.Ref] == browserSource {
					e.Origins[old.Ref] = bridgeSource
				}
				e.IssuerComplete = false
				r.reopen()
				label = "Pending → posted · " + old.Ref
			}
		}
	}
	if e.Feed == nil {
		e.Feed = map[string]feedLink{}
	}
	e.Feed[c.Ref] = feedLink{m.Ref, m.Manual, c}
	r.acquired(event)
	return label, nil
}
