package workspaceapp

import "strings"

// Facts exist only in the private response. The renderer never infers a
// payment from a check box or computes a purchase from a statement balance.
type statementFacts struct {
	Labels    map[string][]preference `json:"labels,omitempty"`
	Coverage  transactionCoverage     `json:"coverage"`
	Remaining *int64                  `json:"remaining"`
	Postings  []posting               `json:"postings,omitempty"`
}

type posting struct {
	Ref      string `json:"ref"`
	Merchant string `json:"merchant"`
	Date     string `json:"date"`
	Cents    int64  `json:"cents"`
	Category string `json:"category,omitempty"`
	Status   string `json:"status"`
}

func (s State) facts(r Record) statementFacts {
	var facts statementFacts
	if n, ok := r.remaining(); ok {
		facts.Remaining = &n
	}
	if r.Evidence != nil {
		facts.Labels = map[string][]preference{}
		for _, c := range r.Evidence.Charges {
			for _, field := range []string{"merchant", "category", "recurring"} {
				if field == "merchant" && r.Evidence.Corrections[c.Ref] != "" || field == "category" && r.Evidence.Links[c.Ref].Category != "" {
					continue
				}
				if p := s.rule(r, c.Ref, "", c.Merchant, field); p.ID != "" {
					facts.Labels[c.Ref] = append(facts.Labels[c.Ref], p)
				}
			}
		}
		postings := s.postings(r)
		facts.Coverage = s.coverage(r, postings)
		if s.Active.Transactions {
			facts.Postings = postings
		}
	}
	return facts
}

func (s State) postings(r Record) []posting {
	var out []posting
	proof := r.Evidence
	refs := make(map[string]int)
	type fingerprint struct {
		date, merchant string
		amount         int64
	}
	seen := make(map[fingerprint]int)
	key := func(c Charge) fingerprint { return fingerprint{c.Date, strings.ToLower(s.merchant(r, c)), c.Cents} }
	for _, c := range proof.Charges {
		refs[c.Ref]++
		if !c.Pending {
			seen[key(c)]++
		}
	}
	for _, c := range proof.Charges {
		p := posting{Ref: c.Ref, Merchant: s.merchant(r, c), Date: c.Date, Cents: c.Cents}
		link, linked := proof.Links[c.Ref]
		switch {
		case nonPurchase.MatchString(c.Merchant):
			p.Status = "Not a purchase"
		case refs[c.Ref] != 1:
			p.Status = "Ambiguous reference"
		case c.Pending:
			p.Status = "Pending"
		case linked && link.Posting != c:
			p.Status = "Changed posting"
		case !linked && seen[key(c)] > 1:
			p.Status = "Possible duplicate"
		case !linked:
			p.Status = "Not linked"
		case link.Excluded:
			p.Status = "Excluded"
		default:
			p.Status, p.Category = "Linked", link.Category
			if p.Category == "" {
				p.Category = s.rule(r, c.Ref, "", c.Merchant, "category").applied()
			}
		}
		out = append(out, p)
	}
	for ref := range proof.Links {
		if refs[ref] == 0 {
			out = append(out, posting{Ref: ref, Status: "Missing posting"})
		}
	}
	return out
}
