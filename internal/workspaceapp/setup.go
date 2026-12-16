package workspaceapp

import (
	"errors"
	"slices"
	"strings"

	"github.com/google/uuid"
)

// Setup belongs to the encrypted app, never the portable design or guide.
// A nil plan denotes an older or independently installed workspace. Progress
// is derived from saved items, not a cursor that can drift after edits.
type setupPlan struct {
	Scope      []selection `json:"scope,omitempty"`
	Priorities []string    `json:"priorities,omitempty"`
	Timing     string      `json:"timing,omitempty"`
	Paused     bool        `json:"paused,omitempty"`
	Skipped    bool        `json:"skipped,omitempty"`
	Focus      string      `json:"focus,omitempty"`
	Accounts   []account   `json:"accounts,omitempty"`
}

type account struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Name string `json:"name"`
}

var errSetup = errors.New("choose a supported setup option for this workspace")

func accountKind(name string) bool {
	return slices.Contains([]string{"Credit cards", "Checking accounts", "Savings accounts", "Bank accounts"}, name)
}

func (s *State) setup(c command) error {
	p := s.Setup
	if p == nil || s.Active == nil {
		return errSetup
	}
	switch c.Mode {
	case "pause", "resume":
		p.Paused = c.Mode == "pause"
	case "skip":
		p.Skipped = true
	case "focus":
		if s.Active.Statements || !slices.ContainsFunc(s.Active.Fields, func(f Field) bool { return f.Name == c.Selected }) {
			return errSetup
		}
		p.Focus, p.Skipped = c.Selected, false
	case "plan":
		if !s.Active.Statements {
			return errSetup
		}
		d := designDraft{Focus: "scope"}
		if err := d.choose(c.Answers); err != nil {
			return errSetup
		}
		for _, item := range c.Answers {
			if !accountKind(item.Name) || s.Active.DepositsOnly && item.Name == "Credit cards" {
				return errSetup
			}
		}
		// Preserve unsupported discovery requests as notes, not targets.
		old := p.Scope
		p.Scope = slices.Clone(c.Answers)
		p.Skipped = false
		for _, item := range old {
			if !accountKind(item.Name) {
				p.Scope = append(p.Scope, item)
			}
		}
	case "account":
		return s.configureAccount(c)
	default:
		return errSetup
	}
	return nil
}

func (s *State) configureAccount(c command) error {
	p := s.Setup
	kind, name := c.Selected, strings.TrimSpace(c.Values["name"])
	if !s.Active.Statements || !accountKind(kind) || s.Active.DepositsOnly && kind == "Credit cards" || name == "" || len(name) > 80 || privateInput.MatchString(name) {
		return errors.New("use a short account nickname, not account numbers or credentials")
	}
	at := slices.IndexFunc(p.Accounts, func(a account) bool { return a.ID == c.ID })
	if c.ID != "" && (at < 0 || p.Accounts[at].Kind != kind) {
		return errSetup
	}
	if c.ID == "" && (len(p.Accounts) >= 400 || !slices.ContainsFunc(p.Scope, func(v selection) bool { return v.Name == kind })) {
		return errSetup
	}
	for _, a := range p.Accounts {
		if a.ID != c.ID && strings.EqualFold(a.Name, name) {
			return errors.New("choose a distinct nickname for each account")
		}
	}
	for _, r := range s.Records {
		if (c.ID == "" || r.Parent != c.ID) && strings.EqualFold(r.Values["Account"], name) {
			return errors.New("this nickname already belongs to a statement. Choose another name")
		}
	}
	if at < 0 {
		p.Accounts = append(p.Accounts, account{ID: uuid.NewString(), Name: name, Kind: kind})
	} else {
		p.Accounts[at].Name = name
		if s.Browser != nil && s.Browser.Parent == c.ID {
			s.Browser.Name = name
		}
		for _, r := range s.Records {
			if r.Parent == c.ID {
				// Preserve the original adapter binding on pre-reconciliation
				// records too. Renaming a card cannot move its issuer history.
				if r.Evidence != nil && r.Evidence.IssuerAccount == "" && slices.Contains(issuers, Issuer{Site: r.Source, Account: r.Values["Account"]}) {
					r.Evidence.IssuerAccount = r.Values["Account"]
				}
				r.Values["Account"] = name
			}
		}
	}
	return nil
}
