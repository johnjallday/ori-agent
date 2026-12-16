package workspaceapp

import (
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
)

// An imported positive amount is not necessarily a purchase. Never use a
// display correction to turn a payment or balance line into spending.
var nonPurchase = regexp.MustCompile(`(?i)\b(?:payments?|auto[ -]?pay|balances?)\b`)

// Inspection, the completeness of the purchase set and the outstanding
// balance answer different questions. These reasons are private projections,
// never copied into an HQ notification or a design prompt.
type transactionCoverage struct {
	Basis      string   `json:"basis"`
	Issues     []string `json:"issues,omitempty"`
	CanConfirm bool     `json:"can_confirm,omitempty"`
}

func (r Record) reopen() {
	r.Values["Reviewed"] = "false"
	r.Evidence.ConfirmedAt = nil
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
		case "Linked", "Excluded", "Not linked", "Not a purchase":
		default:
			out.Issues = append(out.Issues, p.Status+" · "+p.Ref)
		}
	}
	if len(r.Manual) > 0 {
		out.Issues = append(out.Issues, "Manual transactions are outside the source. Check for overlap with imported charges")
	}
	if !e.IssuerComplete && slices.ContainsFunc(e.Charges, func(c Charge) bool { return e.Origins[c.Ref] == bridgeSource }) {
		out.Issues = append(out.Issues, "Match Bridge purchases against a statement before confirming coverage")
	}
	if !e.IssuerComplete && len(e.Charges) == 0 {
		out.Issues = append(out.Issues, "No purchase evidence. Import transactions or review a complete issuer statement")
	}
	if len(out.Issues) > 0 {
		return out
	}
	switch {
	case e.IssuerComplete:
		out.Basis = "issuer"
	case e.ConfirmedAt != nil:
		out.Basis = "owner"
	case e.FilePurchases || r.Source == "CSV" || r.Source == "PDF":
		if !slices.ContainsFunc(postings, func(p posting) bool { return p.Status == "Linked" || p.Status == "Not linked" }) {
			out.Issues = append(out.Issues, "No distinct purchases. Check the original statement")
		} else if r.Values["Reviewed"] != "true" {
			out.Issues = append(out.Issues, "Inspect the statement before confirming transaction coverage")
		} else {
			out.CanConfirm = true
		}
	default:
		out.Issues = append(out.Issues, "Read the complete purchase list from the issuer or import a statement file")
	}
	return out
}

func (s *State) confirmCoverage(c command) error {
	if s.Active != nil && s.Active.Statements && c.Values["checked"] == "all-purchases" && len(c.Values) == 1 {
		for _, r := range s.Records {
			if r.ID == c.ID && r.Evidence != nil && s.coverage(r, s.postings(r)).CanConfirm {
				now := time.Now().UTC()
				r.Evidence.ConfirmedAt = &now
				return nil
			}
		}
	}
	return errors.New("inspect the imported statement and resolve transaction gaps before confirming coverage")
}

func (s State) needsDecision(r Record) bool {
	if r.outstanding() {
		return true
	}
	return !r.Deposit && s.coverage(r, s.postings(r)).Basis == ""
}
