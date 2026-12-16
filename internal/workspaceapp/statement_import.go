package workspaceapp

import (
	"errors"
	"fmt"
	"slices"
	"strings"
)

// Files and the inert portal share the account/cycle join, not the authority
// to assert a payment. Only the supervised adapter supplies a nonempty site.
func (s *State) reconcileStatement(values map[string]string, incoming Evidence, parent string, deposit bool, event sourceEvent, site, match string) ([]string, error) {
	// Normalize and validate the entire incoming statement before any merge.
	if err := s.normalizeStatement(values, deposit); err != nil {
		return nil, err
	}
	next := newStatement(values, event.Source, parent, deposit)
	at := -1
	for i, old := range s.Records {
		if old.Values["Period"] != values["Period"] || !strings.EqualFold(old.Values["Account"], values["Account"]) {
			continue
		}
		if at >= 0 || old.Parent != parent || old.Deposit != deposit || old.Evidence == nil {
			return nil, errors.New("ambiguous account or statement. Verify the destination")
		}
		at = i
	}
	isPortal := site != ""
	var lines []string
	if at < 0 {
		if len(s.Records) >= 500 || match != "" {
			return nil, errStatement
		}
		if !isPortal && values["Balance"] == "" && values["Minimum"] == "" && values["Due date"] == "" && len(incoming.Charges) == 0 {
			return nil, errStatement
		}
		lines = append(lines, "New statement")
	} else {
		old := s.Records[at]
		// A nickname alone cannot authorize attribution of fictional payments to
		// a manual/file record. Require the owner to identify that exact record.
		if isPortal && old.Source != site && match != old.ID {
			return nil, errors.New("confirm this is the same fictional account and cycle before combining evidence")
		}
		next.ID, next.Manual, next.History, next.Corrected = old.ID, old.Manual, old.History, old.Corrected
		next.Evidence = old.Evidence
		next.Source = old.Source
		if isPortal {
			next.Source = site
		}
		values["Account"] = old.Values["Account"]
		values["Reviewed"] = old.Values["Reviewed"]
		for _, k := range []string{"Balance", "Minimum", "Due date"} {
			before, after := old.Values[k], values[k]
			switch {
			case before == after:
				continue
			case before == "":
				next.reopen()
			case after == "":
				values[k] = before
			default:
				// Never silently replace a known amount, correction or due date.
				values[k] = before
				event.Conflict = true
				description := fmt.Sprintf("Conflict · keep %s %s, not %s", k, before, after)
				next.conflict(description)
				lines = append(lines, description)
			}
		}
	}
	proof := next.Evidence
	if !isPortal && len(incoming.Charges) > 0 && (event.Source == "PDF" || event.Source == "CSV") {
		proof.FilePurchases = true
	}
	if isPortal {
		if proof.IssuerAccount != "" && !strings.EqualFold(proof.IssuerAccount, values["Account"]) {
			return nil, errors.New("this statement is already bound to a different fictional issuer account")
		}
		proof.IssuerAccount = values["Account"]
		for _, payment := range incoming.Payments {
			if err := next.observePayment(payment); err != nil {
				return nil, err
			}
		}
	}
	if values["Balance"] == "" || !deposit && (values["Due date"] == "" || values["Minimum"] == "") {
		event.Partial = true
	}
	details, err := next.mergePurchases(incoming.Charges, &event, isPortal)
	if err != nil {
		return nil, err
	}
	// Only an exact, supervised full purchase set supplies issuer coverage.
	// A file replay must neither grant nor erase that provenance.
	if isPortal && incoming.IssuerComplete {
		complete := len(incoming.Charges) == len(proof.Charges)
		for _, c := range incoming.Charges {
			complete = complete && slices.Contains(proof.Charges, c)
		}
		if proof.IssuerComplete != complete {
			next.reopen()
		}
		proof.IssuerComplete = complete
	}
	lines = append(lines, fmt.Sprintf("%s · %s · Balance %s", values["Account"], values["Period"], values["Balance"]))
	if !deposit {
		lines = append(lines, "Minimum "+values["Minimum"]+" · Due "+values["Due date"])
	}
	next.acquired(event)
	if at < 0 {
		s.Records = append(s.Records, next)
	} else {
		s.Records[at] = next
	}
	return append(lines, details...), nil
}

func (r *Record) mergePurchases(charges []Charge, event *sourceEvent, portal bool) ([]string, error) {
	proof := r.Evidence
	if proof.Origins == nil {
		proof.Origins = map[string]string{}
	}
	var lines []string
	seen := map[string]Charge{}
	for _, c := range charges {
		state := "posted"
		if c.Pending {
			state = "pending"
		}
		label := fmt.Sprintf("%s · %s · %s · %s · %s", c.Ref, c.Merchant, c.Date, money(c.Cents), state)
		if previous, ok := seen[c.Ref]; ok && previous.Pending == c.Pending {
			return nil, errors.New("duplicate purchase reference in selection. Choose one or assign distinct references")
		}
		seen[c.Ref] = c
		at := slices.IndexFunc(proof.Charges, func(old Charge) bool { return old.Ref == c.Ref })
		file := event.Source == "PDF" || event.Source == "CSV"
		if at < 0 {
			if file && !strings.HasPrefix(c.Ref, "distinct-") {
				for _, old := range proof.Charges {
					if proof.Origins[old.Ref] == browserSource && overlaps(old, c) {
						return nil, fmt.Errorf("possible browser overlap. Use reference %s for the same purchase or prefix the file reference with distinct- for a different one", old.Ref)
					}
				}
			}
			// A file and Bridge do not share a reference namespace. Make
			// the owner resolve overlap in the editable file worksheet.
			if file && len(proof.Feed) > 0 && !strings.HasPrefix(c.Ref, "distinct-") {
				for _, old := range proof.Charges {
					if _, fromFeed := proof.Feed[old.Ref]; fromFeed && overlaps(old, c) {
						return nil, fmt.Errorf("possible Bridge duplicate %s. Use reference %s for the same purchase or prefix the file reference with distinct- for a different one", c.Merchant, old.Ref)
					}
				}
				for _, link := range proof.Feed {
					if link.Manual != "" && overlaps(link.Seen, c) {
						return nil, errors.New("possible manual overlap. Omit the matched row or prefix the file reference with distinct- for a different purchase")
					}
				}
			}
			if len(proof.Charges) >= 500 {
				return nil, errors.New("this statement has reached its purchase limit")
			}
			for _, other := range proof.Charges {
				if other.Date == c.Date && other.Cents == c.Cents && strings.EqualFold(other.Merchant, c.Merchant) {
					lines = append(lines, "Possible duplicate · compare "+other.Ref+" with "+c.Ref+". Different references stay separate")
					event.Conflict = true
					break
				}
			}
			for _, other := range r.Manual {
				if other.Date == c.Date && other.Cents == c.Cents && strings.EqualFold(other.Merchant, c.Merchant) {
					lines = append(lines, "Possible manual duplicate · verify before linking "+c.Ref)
					event.Conflict = true
					break
				}
			}
			proof.Charges = append(proof.Charges, c)
			proof.Origins[c.Ref] = event.Source
			lines = append(lines, "Add · "+label)
			proof.IssuerComplete = false
			r.reopen()
			continue
		}
		old := proof.Charges[at]
		if old == c || !old.Pending && c.Pending && old.Cents == c.Cents && strings.EqualFold(old.Merchant, c.Merchant) {
			if (portal || file && (proof.Origins[c.Ref] == bridgeSource || proof.Origins[c.Ref] == browserSource)) && old == c {
				proof.Origins[c.Ref] = event.Source
			}
			lines = append(lines, "Already saved · "+label)
			continue
		}
		if old.Pending && !c.Pending && strings.EqualFold(old.Merchant, c.Merchant) && old.Cents == c.Cents {
			proof.Charges[at] = c
			proof.Origins[c.Ref] = event.Source
			proof.IssuerComplete = false
			r.reopen()
			lines = append(lines, "Pending → posted · "+label)
		} else {
			event.Conflict = true
			description := fmt.Sprintf("Conflict · keep %s %s %s instead of %s. Use a new reference for a distinct purchase", old.Date, old.Merchant, money(old.Cents), label)
			if _, seen := proof.Conflicts[description]; !seen {
				if proof.Alternatives == nil {
					proof.Alternatives = map[string]int{}
				}
				proof.Alternatives[c.Ref]++
			}
			r.conflict(description)
			lines = append(lines, description)
		}
	}
	return lines, nil
}
