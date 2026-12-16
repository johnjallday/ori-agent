package workspaceapp

import (
	"errors"
	"slices"
	"strings"

	"github.com/google/uuid"
)

// The match is always source text, never the result of another rule. A blank
// account and record mean the owner explicitly chose the whole collection.
type ruleTarget struct {
	Collection string `json:"collection,omitempty"`
	Field      string `json:"field"`
	Match      string `json:"match"`
	Account    string `json:"account,omitempty"`
	Record     string `json:"record,omitempty"`
	Ref        string `json:"ref,omitempty"`
}

type preference struct {
	ruleTarget
	ID     string `json:"id"`
	Value  string `json:"value"`
	Effect string `json:"effect"`
	Paused bool   `json:"paused,omitempty"`
}

var errPreference = errors.New("choose an existing entry, an explicit scope and a short classification")

func (r Record) accountKey() string {
	if r.Parent != "" {
		return r.Parent
	}
	return "name:" + strings.ToLower(r.Values["Account"])
}

func (s State) reminderAccounts() map[string]string {
	out := map[string]string{}
	if s.Setup != nil {
		for _, a := range s.Setup.Accounts {
			out[a.ID] = a.Name
		}
	}
	for _, r := range s.Records {
		if r.Evidence != nil {
			out[r.accountKey()] = r.Values["Account"]
		}
	}
	return out
}

// Older aliases have no rule ID. Use a repeatable private ID until the next
// ordinary encrypted save, so a check/confirm pair can address the same alias.
func (s *State) adoptAliases() {
	for raw, alias := range s.Preferences {
		if alias != "" {
			s.Rules = append(s.Rules, preference{ruleTarget: ruleTarget{Field: "merchant", Match: raw}, ID: uuid.NewSHA1(uuid.NameSpaceOID, []byte(raw)).String(), Value: alias, Effect: "apply"})
		}
	}
	s.Preferences = nil
}

func (s State) rule(r Record, ref, collection, raw, field string) preference {
	var best preference
	for _, p := range s.Rules {
		if p.Paused || p.Collection != collection || p.Field != field || p.Match != raw {
			continue
		}
		switch {
		case p.Record != "":
			if p.Record == r.ID && p.Ref == ref {
				return p
			}
		case p.Account != "":
			if p.Account == r.accountKey() {
				best = p
			}
		case best.Account == "":
			best = p
		}
	}
	return best
}

func (p preference) applied() string {
	if p.Effect == "apply" {
		return p.Value
	}
	return ""
}

// Bind the scope and original description on the server, not from a label or
// account name supplied by a form. Local collections use their first text key.
func (s State) target(c command) (ruleTarget, error) {
	v := c.Values
	t := ruleTarget{Field: v["field"]}
	rows, name := s.Records, s.Active.first("text")
	if c.Collection != "" {
		rows, name = s.Children[c.Collection], "Name"
	}
	i := slices.IndexFunc(rows, func(r Record) bool { return r.ID == c.ID })
	if i < 0 {
		return t, errPreference
	}
	r := rows[i]
	if s.Active.Statements {
		if r.Deposit || r.Evidence == nil || !slices.Contains([]string{"merchant", "category", "recurring"}, t.Field) {
			return t, errPreference
		}
		for _, charge := range r.Evidence.Charges {
			if charge.Ref == v["ref"] && !nonPurchase.MatchString(charge.Merchant) {
				t.Match = charge.Merchant
			}
		}
	} else {
		if t.Field != "classification" || v["ref"] != "" {
			return t, errPreference
		}
		t.Collection, t.Match = s.Active.Collection, r.Values[name]
		if c.Collection != "" {
			t.Collection = c.Collection
		}
	}
	if t.Match == "" {
		return t, errPreference
	}
	switch v["scope"] {
	case "once":
		if t.Field == "merchant" || v["effect"] != "apply" {
			return t, errPreference
		}
		t.Record, t.Ref = r.ID, v["ref"]
	case "account":
		if !s.Active.Statements {
			return t, errPreference
		}
		t.Account = r.accountKey()
	case "workspace": // Never the default.
	default:
		return t, errPreference
	}
	return t, nil
}

func (s State) localLabels() map[string]preference {
	out := map[string]preference{}
	add := func(collection, name string, rows []Record) {
		for _, r := range rows {
			if r.Values["Category"] != "" || r.Values["Classification"] != "" {
				continue // Explicit fields are not defaults.
			}
			if p := s.rule(r, "", collection, r.Values[name], "classification"); p.ID != "" {
				out[r.ID] = p
			}
		}
	}
	add(s.Active.Collection, s.Active.first("text"), s.Records)
	for collection, rows := range s.Children {
		add(collection, "Name", rows)
	}
	return out
}

func (s *State) preference(c command) error {
	if s.Active == nil {
		return errPreference
	}
	s.adoptAliases()
	v := c.Values
	op := v["operation"]
	if op == "mute" || op == "unmute" {
		if s.reminderAccounts()[c.ID] == "" {
			return errPreference
		}
		if s.Muted == nil {
			s.Muted = map[string]bool{}
		}
		if op == "mute" {
			s.Muted[c.ID] = true
		} else {
			delete(s.Muted, c.ID)
		}
		return nil
	}
	var p preference
	at := slices.IndexFunc(s.Rules, func(old preference) bool { return old.ID == c.ID })
	if op == "remember" {
		t, err := s.target(c)
		if err != nil {
			return err
		}
		at = slices.IndexFunc(s.Rules, func(old preference) bool { return old.ruleTarget == t })
		p = preference{ruleTarget: t, ID: uuid.NewString()}
	} else if at < 0 {
		return errPreference
	} else {
		p = s.Rules[at]
	}
	before := slices.Clone(s.Rules)
	switch op {
	case "pause", "resume":
		s.Rules[at].Paused = op == "pause"
	case "forget":
		s.Rules = slices.Delete(s.Rules, at, at+1)
	case "remember", "edit":
		p.Value, p.Effect = strings.TrimSpace(v["value"]), v["effect"]
		if p.Value == "" || len(p.Value) > 80 || (p.Effect != "apply" && p.Effect != "suggest") ||
			(p.Record != "" && p.Effect != "apply") || (p.Field == "recurring" && !slices.Contains([]string{"Subscription", "Not recurring"}, p.Value)) {
			return errPreference
		}
		if at >= 0 {
			p.ID = s.Rules[at].ID
			s.Rules[at] = p
		} else if len(s.Rules) < 500 {
			s.Rules = append(s.Rules, p)
		} else {
			return errors.New("forget an unused preference first")
		}
	default:
		return errPreference
	}
	// An alias can change duplicate detection. Recheck only affected rows;
	// changing a label or suggestion must not confirm any statement.
	if p.Field == "merchant" {
		old := State{Rules: before}
		for _, r := range s.Records {
			if r.Evidence == nil {
				continue
			}
			for _, item := range r.Evidence.Charges {
				if item.Merchant == p.Match && old.merchant(r, item) != s.merchant(r, item) {
					r.reopen()
					break
				}
			}
		}
	}
	return nil
}
