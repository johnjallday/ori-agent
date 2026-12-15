package workspaceapp

import (
	"errors"
	"slices"
)

func (s State) hasManualExpenses() bool {
	return slices.ContainsFunc(s.Records, func(r Record) bool { return len(r.Manual) > 0 })
}

func (s State) hasCategorizedSpending() bool {
	if s.Active == nil || !s.Active.Transactions {
		return false
	}
	for _, r := range s.Records {
		if slices.ContainsFunc(r.Manual, func(v manualExpense) bool { return v.Category != "" }) {
			return true
		}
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
		return errors.New("add a manual transaction or link a posted charge and give it a category first. Statement balances are not spending")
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
			needs[i].Gap = "A spending chart needs categorized transactions, not balances. Add local categorization to enter manual transactions under a statement or link posted charges. Review this change first. No account connection."
			offer = "Add linked transactions"
		case !s.Categorized:
			needs[i].Gap = "In private records, choose Add manual transaction under a statement and enter a category, or edit an uncategorized entry. Add a statement first if needed. Balances never count as spending."
			if s.Active.HideEntry {
				needs[i].Gap += " To add a statement, show the entry form in Customize layout."
			}
			needs[i].Records = canStart && n.Status == "Open"
		case !s.Active.Analysis:
			needs[i].Gap = "Categorized spending is available. Review a spending chart with fictional examples first. Manual entries are not issuer evidence. Missing coverage stays visible."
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
	if s.hasManualExpenses() {
		d.Transactions = true
	}
	return &d
}
