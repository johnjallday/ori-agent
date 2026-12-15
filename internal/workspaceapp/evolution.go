package workspaceapp

import (
	"errors"
	"slices"
)

func (s State) hasCategorizedPosting() bool {
	if s.Active == nil || !s.Active.Transactions {
		return false
	}
	for _, r := range s.Records {
		for _, p := range s.facts(r).Postings {
			if p.Status == "Linked" && p.Category != "" {
				return true
			}
		}
	}
	return false
}

func (s State) checkCoverage(d Design) error {
	// Losing a posting must not strand an already installed view. It will
	// show incomplete coverage, but a new chart needs positive evidence.
	if d.Statements && d.Analysis && (s.Active == nil || !s.Active.Analysis) && !s.Categorized {
		return errors.New("link a posted transaction and give it a category first. Statement balances are not spending")
	}
	return nil
}

// Only suggest a new review outside a pending edit. These are fixed local
// commands, not previously stored owner text or provider instructions.
func (s State) describeReadiness(needs []needDescription, canStart bool) {
	if s.Active == nil || !s.Active.Statements {
		return
	}
	for i, n := range needs {
		if n.ID != "spending" {
			continue
		}
		var offer string
		switch {
		case !s.Active.Transactions:
			needs[i].Gap = "A spending chart needs categorized transactions, not balances. Add local categorization, then link posted charges in your private records. No account connection."
			offer = "Add linked transactions"
		case !s.Categorized:
			needs[i].Gap = "Open a posted charge under Transactions, enter its category and link it. No categorized posting is available yet. Balances never count as spending."
		case !s.Active.Analysis:
			needs[i].Gap = "Categorized postings are available. Review a spending chart with fictional examples first. Missing coverage stays visible."
			offer = "Review category spending chart"
		case s.Active.HideSummary:
			needs[i].Gap = "The chart is in the hidden summary. Use Customize layout to show it again."
		default:
			needs[i].Gap = "Your spending chart is active. Check coverage in the private summary before resolving this need."
		}
		if canStart && n.Status == "Open" {
			needs[i].Offer = offer
		}
	}
}

// Roll back presentation, never restore an earlier data snapshot. Fields
// and relations are additive: keep the current schema so even newly added
// corrections and references remain visible/editable after rollback.
func (s State) rollbackDesign() *Design {
	d := *s.Previous
	d.Fields = slices.Clone(s.Active.Fields)
	d.Related = slices.Clone(s.Active.Related)
	return &d
}
