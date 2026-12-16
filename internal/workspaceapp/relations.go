package workspaceapp

import (
	"errors"
	"regexp"
	"slices"
	"strings"
)

// A child always points at exactly one primary record. Neither a correction
// nor a new row with the same display name may retarget another record.
type Collection struct {
	Name   string  `json:"name"`
	Fields []Field `json:"fields"`
}

var (
	linkedRequest = regexp.MustCompile(`^(?:add|include|create) (?:a |an )?(?:linked|related) (?:collection (?:of |for )?)?([\pL -]+?)(?: collection)?[.!]?$`)
	errRelation   = errors.New("choose a distinct linked collection and one existing parent record. Names alone cannot identify a record")
)

func linkedCollection(name string) Collection {
	fields := []Field{{"Name", "text", true}, {"Date", "date", false}, {"Category", "text", false}, {"Amount", "number", false}, {"Completed", "check", false}}
	if name == "Loans" {
		fields = []Field{{"Name", "text", true}, {"Due date", "date", false}, {"Category", "text", false}, {"Returned", "check", false}}
	}
	return Collection{Name: name, Fields: fields}
}

// Host-defined edits are resolved before discovery or optional inference.
func (d *Design) extension(text string) (bool, error) {
	if handled, err := d.composeComponent(text); handled {
		return true, err
	}
	switch strings.TrimRight(text, ".!") {
	case "add grouped charts", "add grouped summaries", "add an analysis view":
		if !d.Statements {
			d.HideSummary = false
			d.Analysis = true
			return true, nil
		}
	case "remove grouped charts", "remove spending chart":
		d.Analysis = false
		return true, nil
	}
	if d.Statements {
		switch strings.TrimRight(text, ".!") {
		case "review category spending chart":
			if !d.Transactions {
				return true, errRelation
			}
			d.HideSummary = false
			d.Analysis = true
			return true, nil
		case "add linked transactions", "link transactions", "add categorization", "categorize transactions", "add linked accounts and transactions":
			d.Transactions = true
			return true, nil
		}
	}
	if match := linkedRequest.FindStringSubmatch(text); match != nil {
		if d.Statements {
			return true, errRelation
		}
		name := initialLabel(match[1])
		d.Related = append(slices.Clone(d.Related), linkedCollection(name))
		return true, nil
	}
	return false, nil
}

func (d Design) validateRelations(current *Design) error {
	if d.Statements && d.Analysis && !d.Transactions || len(d.Related) > 4 || d.Statements && len(d.Related) > 0 || !d.Statements && d.Transactions {
		return errRelation
	}
	seen := map[string]bool{strings.ToLower(d.Collection): true}
	for _, col := range d.Related {
		key := strings.ToLower(col.Name)
		if seen[key] || !designLabel(col.Name) || !slices.Equal(col.Fields, linkedCollection(col.Name).Fields) {
			return errRelation
		}
		seen[key] = true
	}
	if current != nil {
		for _, col := range current.Related {
			if !slices.ContainsFunc(d.Related, func(next Collection) bool { return next.Name == col.Name }) {
				return errChange
			}
		}
	}
	return nil
}

func (s *State) child(c command) error {
	if s.Active == nil {
		return errRelation
	}
	i := slices.IndexFunc(s.Active.Related, func(col Collection) bool { return col.Name == c.Collection })
	if i < 0 {
		return errRelation
	}
	rows := s.Children[c.Collection]
	at := slices.IndexFunc(rows, func(r Record) bool { return r.ID == c.ID })
	if c.Action == "delete" {
		if at < 0 {
			return errRecord
		}
		s.Children[c.Collection] = slices.Delete(rows, at, at+1)
		return nil
	}
	if c.Parent == "" || !slices.ContainsFunc(s.Records, func(r Record) bool { return r.ID == c.Parent }) {
		return errRelation
	}
	col := s.Active.Related[i]
	// Reuse the existing typed record validator and UUID/correction rules.
	child := State{Active: &Design{Collection: col.Name, Fields: col.Fields}, Records: rows}
	if err := child.put(c.ID, c.Values); err != nil {
		return err
	}
	if at < 0 {
		at = len(child.Records) - 1
	}
	child.Records[at].Parent = c.Parent
	if s.Children == nil {
		s.Children = make(map[string][]Record)
	}
	s.Children[c.Collection] = child.Records
	return nil
}

func (s State) referenced(id string) bool {
	for _, rows := range s.Children {
		if slices.ContainsFunc(rows, func(r Record) bool { return r.Parent == id }) {
			return true
		}
	}
	for _, r := range s.Records {
		for _, f := range s.Active.Fields {
			if f.Kind == "link" && r.Values[f.Name] == id {
				return true
			}
		}
	}
	return false
}

// Links are local annotations, not a second source of transaction amounts.
// A reference is scoped to its statement. Reused references with changed
// observations require a fresh decision, even after a source refresh.
type chargeLink struct {
	Posting  Charge `json:"posting"`
	Category string `json:"category"`
	Excluded bool   `json:"excluded,omitempty"`
}

func (s *State) linkCharge(c command) error {
	if s.Active == nil || !s.Active.Transactions || !slices.Contains([]string{"include", "exclude", "unlink"}, c.Mode) {
		return errRelation
	}
	ref := c.Values["ref"]
	category := strings.TrimSpace(c.Values["category"])
	if ref == "" || len(category) > 80 {
		return errRelation
	}
	for _, r := range s.Records {
		if r.ID != c.ID || r.Evidence == nil {
			continue
		}
		proof := r.Evidence
		if c.Mode == "unlink" {
			if _, ok := proof.Links[ref]; !ok {
				return errRelation
			}
			r.reopen()
			delete(proof.Links, ref)
			return nil
		}
		var posting Charge
		for _, charge := range proof.Charges {
			if charge.Ref == ref {
				if charge.Pending || nonPurchase.MatchString(charge.Merchant) || posting.Ref != "" {
					return errRelation
				}
				posting = charge
			}
		}
		if posting.Ref == "" {
			return errRelation
		}
		if proof.Links == nil {
			proof.Links = make(map[string]chargeLink)
		}
		next := chargeLink{posting, category, c.Mode == "exclude"}
		if proof.Links[ref] != next {
			r.reopen()
		}
		proof.Links[ref] = next
		return nil
	}
	return errRelation
}
