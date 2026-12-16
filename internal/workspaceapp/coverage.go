package workspaceapp

import (
	"slices"
	"strings"
)

// Inspection, the completeness of the purchase set and the outstanding
// balance answer different questions. These reasons are private projections,
// never copied into an HQ notification or a design prompt.
type transactionCoverage struct {
	Basis  string   `json:"basis"`
	Issues []string `json:"issues,omitempty"`
}

func (r Record) reopen() {
	r.Values["Reviewed"] = "false"
}

// Keep unresolved conflicts beyond the eight-entry source history. An exact
// replay of an already adjudicated alternative isn't a new decision.
func (r Record) conflict(description string) {
	e := r.Evidence
	if e.Conflicts == nil {
		e.Conflicts = map[string]bool{}
	}
	if _, seen := e.Conflicts[description]; !seen {
		e.Conflicts[description] = false
		r.reopen()
	}
}

func (s State) coverage(r Record, postings []posting) transactionCoverage {
	var out transactionCoverage
	e := r.Evidence
	if e == nil || r.Deposit {
		return out
	}
	for _, field := range []string{"Balance", "Minimum", "Due date"} {
		if r.Values[field] == "" {
			out.Issues = append(out.Issues, "Missing "+strings.ToLower(field))
		}
	}
	for description, resolved := range e.Conflicts {
		if !resolved {
			out.Issues = append(out.Issues, description)
		}
	}
	slices.Sort(out.Issues)
	for _, p := range postings {
		switch p.Status {
		case "Linked", "Excluded", "Not linked":
		default:
			out.Issues = append(out.Issues, p.Status+" · "+p.Ref)
		}
	}
	if len(r.Manual) > 0 {
		out.Issues = append(out.Issues, "Manual transactions are outside the source. Check for overlap with imported charges")
	}
	if !e.IssuerComplete && len(e.Charges) == 0 {
		out.Issues = append(out.Issues, "No purchase evidence. Import transactions or review a complete issuer statement")
	}
	if len(out.Issues) == 0 && e.IssuerComplete {
		out.Basis = "issuer"
	}
	return out
}

func (s State) needsDecision(r Record) bool {
	if r.outstanding() {
		return true
	}
	return !r.Deposit && s.coverage(r, s.postings(r)).Basis == ""
}
