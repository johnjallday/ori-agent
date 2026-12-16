package workspaceapp

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Statement reconciliation is a trusted host capability, not generated math.
// The regular collection, record list and forms remain the UI. A manual entry
// is never evidence of posting. Only a supervised issuer observation can supply
// payment or reversal events. Refreshes reconcile references within one cycle.
var statementFields = []Field{{"Account", "text", true}, {"Period", "text", true}, {"Balance", "number", false}, {"Minimum", "number", false}, {"Due date", "date", false}, {"Reviewed", "check", false}}
var depositFields = []Field{{"Account", "text", true}, {"Period", "text", true}, {"Balance", "number", false}, {"Reviewed", "check", false}}
var errStatement = errors.New("check account, statement month, due date and amounts. Use nonnegative amounts with at most two decimals")

type Payment struct {
	Period string `json:"period,omitempty"`
	Ref    string `json:"ref"`
	Status string `json:"status"`
	Cents  int64  `json:"cents"`
}
type Charge struct {
	Ref      string `json:"ref"`
	Merchant string `json:"merchant"`
	Date     string `json:"date"`
	Cents    int64  `json:"cents"`
	Pending  bool   `json:"pending,omitempty"`
}
type Evidence struct {
	ConfirmedAt    *time.Time            `json:"confirmed_at,omitempty"`
	FilePurchases  bool                  `json:"file_purchases,omitempty"`
	IssuerComplete bool                  `json:"issuer_complete,omitempty"`
	Conflicts      map[string]bool       `json:"conflicts,omitempty"`
	Origins        map[string]string     `json:"origins,omitempty"`
	Links          map[string]chargeLink `json:"links,omitempty"`
	IssuerAccount  string                `json:"issuer_account,omitempty"`
	Reports        []paymentReport       `json:"reports,omitempty"`
	Payments       []Payment             `json:"payments,omitempty"`
	Charges        []Charge              `json:"charges,omitempty"`
	Corrections    map[string]string     `json:"corrections,omitempty"`
	DueOverride    string                `json:"due_override,omitempty"`
}

func cents(v string) (int64, bool) {
	if !number.MatchString(v) || strings.HasPrefix(v, "-") {
		return 0, false
	}
	whole, frac, _ := strings.Cut(v, ".")
	if len(frac) > 2 {
		return 0, false
	}
	n, e := strconv.ParseInt(whole+(frac + "00")[:2], 10, 64)
	return n, e == nil
}
func money(n int64) string { return fmt.Sprintf("%d.%02d", n/100, n%100) }
func (r Record) remaining() (int64, bool) {
	n, ok := cents(r.Values["Balance"])
	if r.Deposit || !ok || r.Evidence == nil {
		return 0, false
	}
	// Older supervised snapshots predate the explicit period. They were
	// already statement-local. Never extrapolate an event to another cycle.
	if !slices.ContainsFunc(issuers, func(i Issuer) bool { return i.Site == r.Source }) {
		return n, true
	}
	posted := map[string]int64{}
	for _, p := range r.Evidence.Payments {
		if p.Ref == "" || p.Cents <= 0 || p.Period != "" && p.Period != r.Values["Period"] {
			continue
		}
		switch p.Status {
		case "posted":
			if _, seen := posted[p.Ref]; !seen {
				posted[p.Ref] = p.Cents
			}
		case "reversed":
			posted[p.Ref] = 0 // terminal: even an older snapshot cannot restore it
		}
	}
	for _, amount := range posted {
		n -= amount
	}
	return max(0, n), true
}
func (r Record) outstanding() bool {
	if r.Deposit {
		return r.Values["Reviewed"] != "true"
	}
	n, known := r.remaining()
	return !known || n > 0 || r.Values["Reviewed"] != "true"
}
func (s *State) manualStatement(c command) error {
	deposit := s.Active.DepositsOnly
	if c.Parent != "" {
		if s.Setup == nil || c.Values == nil {
			return errStatement
		}
		i := slices.IndexFunc(s.Setup.Accounts, func(a account) bool { return a.ID == c.Parent })
		if i < 0 {
			return errStatement
		}
		a := s.Setup.Accounts[i]
		deposit = a.Kind != "Credit cards"
		c.Values["Account"] = a.Name
	} else if s.Setup != nil && len(s.Setup.Accounts) > 0 && c.ID == "" {
		return errors.New("choose a configured account first")
	}
	return s.editStatement(c.ID, c.Values, c.Parent, deposit)
}

func (s *State) normalizeStatement(values map[string]string, deposit bool) error {
	fields := statementFields
	if deposit {
		fields = depositFields
	}
	if s.Active == nil || !s.Active.Statements || s.Active.DepositsOnly && !deposit || len(values) != len(fields)-1 {
		return errStatement
	}
	for _, f := range fields[:len(fields)-1] {
		if _, ok := values[f.Name]; !ok {
			return errStatement
		}
		values[f.Name] = strings.TrimSpace(values[f.Name])
		if len(values[f.Name]) > 80 {
			return errStatement
		}
	}
	account, period := values["Account"], values["Period"]
	if _, e := time.Parse("2006-01", period); e != nil || account == "" {
		return errStatement
	}
	if due := values["Due date"]; due != "" {
		if _, e := time.Parse(time.DateOnly, due); e != nil {
			return errStatement
		}
	}
	for _, k := range []string{"Balance", "Minimum"} {
		if values[k] != "" {
			n, ok := cents(values[k])
			if !ok {
				return errStatement
			}
			values[k] = money(n)
		}
	}
	values["Reviewed"] = "false"
	return nil
}

func newStatement(values map[string]string, source, parent string, deposit bool) Record {
	return Record{ID: uuid.NewString(), Values: values, Updated: time.Now().UTC(), Source: source, Evidence: &Evidence{}, Parent: parent, Deposit: deposit}
}

func (s *State) editStatement(id string, values map[string]string, parent string, deposit bool) error {
	if err := s.normalizeStatement(values, deposit); err != nil {
		return err
	}
	for i, old := range s.Records {
		same := strings.EqualFold(old.Values["Account"], values["Account"]) && old.Values["Period"] == values["Period"]
		if id != "" && old.ID == id && !same {
			return errStatement
		}
		if !same {
			continue
		}
		if old.Parent != parent || old.Deposit != deposit || old.ID != id || !slices.Contains([]string{"Manual", "PDF", "CSV"}, old.Source) {
			return errors.New("a statement already exists. Correct the original instead")
		}
		if old.Values["Balance"] != "" && values["Balance"] == "" {
			return errors.New("incomplete statement. Keep the last good record")
		}
		values["Account"] = old.Values["Account"]
		if old.Values["Due date"] == values["Due date"] && old.Values["Balance"] == values["Balance"] && old.Values["Minimum"] == values["Minimum"] {
			values["Reviewed"] = old.Values["Reviewed"]
		} else {
			old.Corrected = true
			old.reopen()
		}
		old.Values, old.Updated = values, time.Now().UTC()
		s.Records[i] = old
		return nil
	}
	if id != "" || len(s.Records) >= 500 {
		return errStatement
	}
	s.Records = append(s.Records, newStatement(values, "Manual", parent, deposit))
	return nil
}
func (s *State) correct(c command) error {
	for i := range s.Records {
		r := &s.Records[i]
		if r.ID != c.ID || r.Evidence == nil {
			continue
		}
		switch c.Action {
		case "keep-evidence":
			if len(r.Evidence.Conflicts) == 0 {
				return errStatement
			}
			for key := range r.Evidence.Conflicts {
				r.Evidence.Conflicts[key] = true
			}
		case "reviewed":
			if r.Values["Balance"] == "" || !r.Deposit && r.Values["Due date"] == "" {
				return errors.New("a missing statement cannot be reviewed")
			}
			r.Values["Reviewed"] = "true"
		case "due":
			if r.Deposit {
				return errStatement
			}
			v := c.Values["Due date"]
			if _, e := time.Parse(time.DateOnly, v); e != nil {
				return errStatement
			}
			if v != r.Values["Due date"] {
				r.reopen()
				r.Values["Due date"] = v
				r.Evidence.DueOverride = v
				r.Corrected = true
			}
		case "merchant":
			for _, charge := range r.Evidence.Charges {
				if charge.Ref != c.Values["ref"] {
					continue
				}
				v := strings.TrimSpace(c.Values["merchant"])
				if len(v) > 80 {
					return errStatement
				}
				if r.Evidence.Corrections == nil {
					r.Evidence.Corrections = map[string]string{}
				}
				if s.Preferences == nil {
					s.Preferences = map[string]string{}
				}
				before := s.merchant(*r, charge)
				previous := s.Preferences[charge.Merchant]
				switch c.Mode {
				case "once":
					r.Evidence.Corrections[charge.Ref] = v
				case "remember":
					s.Preferences[charge.Merchant] = v
					delete(r.Evidence.Corrections, charge.Ref)
				case "forget":
					delete(s.Preferences, charge.Merchant)
					delete(r.Evidence.Corrections, charge.Ref)
				default:
					return errStatement
				}
				if before != s.merchant(*r, charge) {
					r.reopen()
				}
				if previous != s.Preferences[charge.Merchant] {
					for _, other := range s.Records {
						if other.Evidence != nil && slices.ContainsFunc(other.Evidence.Charges, func(item Charge) bool {
							return item.Merchant == charge.Merchant && other.Evidence.Corrections[item.Ref] == ""
						}) {
							other.reopen()
						}
					}
				}
				r.Corrected = true
				return nil
			}
			return errStatement
		default:
			return errStatement
		}
		return nil
	}
	return errStatement
}
func (s State) merchant(r Record, c Charge) string {
	if v := r.Evidence.Corrections[c.Ref]; v != "" {
		return v
	}
	if v := s.Preferences[c.Merchant]; v != "" {
		return v
	}
	return c.Merchant
}

// Keep the original comparison for single-collection designs. A later
// duplicate decision or a changed posting must also constrain that insight.
func (r Record) comparableCharge(c Charge) bool {
	link, linked := r.Evidence.Links[c.Ref]
	return !c.Pending && !nonPurchase.MatchString(c.Merchant) && (!linked || !link.Excluded && link.Posting == c)
}

// A candidate is a comparison of posted charges, not a subscription or a
// prediction. Both the ledger and private questions use these same checks.
type recurringCandidate struct {
	PriorID  string `json:"prior_id"`
	Merchant string `json:"merchant"`
	Before   Charge `json:"before"`
	After    Charge `json:"after"`
}

func (s State) statementInsights(r Record) ([]string, []recurringCandidate) {
	var candidates []recurringCandidate
	var lines []string
	if r.Evidence == nil {
		return nil, nil
	}
	if r.Deposit {
		if r.Values["Balance"] == "" {
			return []string{"Missing statement balance"}, nil
		}
		return []string{"Deposit balance · not spending"}, nil
	}
	if amount, ok := r.remaining(); ok {
		lines = append(lines, "Still owed · "+money(amount))
		balance, _ := cents(r.Values["Balance"])
		minimum, known := cents(r.Values["Minimum"])
		switch {
		case amount == 0:
			lines = append(lines, "Statement covered · review is separate")
		case len(r.Evidence.Payments) == 0:
			lines = append(lines, "No payment evidence · verify with issuer")
		case known && minimum > 0 && balance-amount >= minimum:
			lines = append(lines, "Minimum covered · balance outstanding")
		default:
			lines = append(lines, "Only issuer-posted payments reduce the balance")
		}
	} else {
		lines = append(lines, "Missing statement · not included in totals")
	}
	lines = append(lines, r.paymentHistory()...)
	month, _ := time.Parse("2006-01", r.Values["Period"])
	previous := month.AddDate(0, -1, 0).Format("2006-01")
	for i, c := range r.Evidence.Charges {
		if c.Pending {
			continue
		}
		name := s.merchant(r, c)
		unique := true
		for j, other := range r.Evidence.Charges {
			if i == j || other.Pending || name != s.merchant(r, other) {
				continue
			}
			unique = false
			_, first := r.Evidence.Links[other.Ref]
			_, second := r.Evidence.Links[c.Ref]
			if j < i && (!first || !second) && other.Date == c.Date && other.Cents == c.Cents {
				lines = append(lines, "Possible duplicate · "+other.Ref+" / "+c.Ref)
			}
		}
		if !unique || !r.comparableCharge(c) || r.Values["Reviewed"] != "true" {
			continue
		}
		for _, old := range s.Records {
			if old.Evidence == nil || old.Parent != r.Parent || !strings.EqualFold(old.Values["Account"], r.Values["Account"]) || old.Values["Period"] != previous || old.Values["Reviewed"] != "true" {
				continue
			}
			var matches []Charge
			for _, before := range old.Evidence.Charges {
				if old.comparableCharge(before) && s.merchant(old, before) == name {
					matches = append(matches, before)
				}
			}
			if len(matches) != 1 {
				continue
			}
			candidates = append(candidates, recurringCandidate{old.ID, name, matches[0], c})
			if c.Cents > matches[0].Cents {
				lines = append(lines, fmt.Sprintf("Price increase · %s · %s %s (%s) → %s (%s)", name, previous, money(matches[0].Cents), matches[0].Ref, money(c.Cents), c.Ref))
			}
		}
	}
	return lines, candidates
}
