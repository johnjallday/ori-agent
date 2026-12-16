package workspaceapp

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

// These projections are private. Neither the description nor its fingerprint
// is a suitable public identifier for an HQ follow-up.
type finding struct {
	ID      string          `json:"id"`
	Kind    string          `json:"kind"`
	Why     string          `json:"why"`
	Sources []findingSource `json:"sources"`
	Status  string          `json:"status,omitempty"`
}

type findingSource struct {
	ID    string `json:"id"`
	Ref   string `json:"ref,omitempty"`
	Label string `json:"label"`
}

type reviewList struct {
	Findings []finding         `json:"findings,omitempty"`
	Gaps     map[string]string `json:"history_gaps,omitempty"`
}

func (list *reviewList) flag(kind, why string, sources ...findingSource) {
	// Sources are in canonical order. Only material evidence participates:
	// no import timestamps, unrelated rows or current clock.
	data, _ := json.Marshal([]any{kind, sources})
	h := sha256.Sum256(data)
	list.Findings = append(list.Findings, finding{ID: hex.EncodeToString(h[:]), Kind: kind, Why: why, Sources: sources})
}

func (s State) reviewList(now time.Time) reviewList {
	list := reviewList{Gaps: map[string]string{}}
	if s.Active == nil {
		return list
	}
	if s.Active.Statements {
		list.statements(s)
	} else {
		list.local(s, now.UTC().Format(time.DateOnly))
	}
	for i := range list.Findings {
		f := &list.Findings[i]
		f.Status = s.Reviews[f.ID]
	}
	return list
}

func (s *State) reviewFinding(c command, now time.Time) error {
	status := c.Values["status"]
	if slices.Contains([]string{"acknowledged", "dismissed", "open"}, status) {
		for _, f := range s.reviewList(now).Findings {
			if f.ID == c.ID {
				if s.Reviews == nil {
					s.Reviews = map[string]string{}
				}
				if status == "open" {
					delete(s.Reviews, c.ID)
				} else {
					s.Reviews[c.ID] = status
				}
				return nil
			}
		}
	}
	return errors.New("review the latest evidence before deciding")
}

var (
	interestLine = regexp.MustCompile(`(?i)\b(?:interest(?: charges?)?|finance charge)\b`)
	feeLine      = regexp.MustCompile(`(?i)\bfees?\b`)
)

func previousMonth(period string) string {
	month, _ := time.Parse("2006-01", period)
	return month.AddDate(0, -1, 0).Format("2006-01")
}

func sourceFor(r Record, p posting) findingSource {
	label := fmt.Sprintf("%s · %s (%s) · $%s", p.Date, p.Merchant, p.Ref, money(p.Cents))
	if n := r.Evidence.Alternatives[p.Ref]; n > 0 {
		label += fmt.Sprintf(" · Saved value · conflicting alternatives: %d", n)
	}
	return findingSource{r.ID, p.Ref, label}
}

// All comparisons by category require the same evidence as the private
// statement report. A known charge can still be inspected in a partial month.
func (s State) comparable(r Record, rows []posting) bool {
	if r.Deposit || r.Values["Reviewed"] != "true" || s.coverage(r, rows).Basis == "" {
		return false
	}
	linked := false
	for _, p := range rows {
		switch p.Status {
		case "Excluded", "Not a purchase":
		case "Linked":
			if p.Category == "" {
				return false
			}
			linked = true
		default:
			return false
		}
	}
	return linked
}

func (list *reviewList) statements(s State) {
	type cycle struct{ account, period string }
	bills := map[cycle]Record{}
	rows := map[string][]posting{}
	for _, r := range s.Records {
		if !r.Deposit && r.Evidence != nil {
			bills[cycle{r.accountKey(), r.Values["Period"]}] = r
			rows[r.ID] = s.postings(r)
		}
	}
	for _, r := range s.Records {
		if r.Deposit || r.Evidence == nil {
			continue
		}
		prior := previousMonth(r.Values["Period"])
		old := bills[cycle{r.accountKey(), prior}]
		history := old.Evidence != nil && old.Values["Reviewed"] == "true" && s.coverage(old, rows[old.ID]).Basis != ""
		known := map[string]bool{}
		if !history {
			list.Gaps[r.ID] = "Insufficient history · need reviewed transaction coverage for " + prior + " to identify new merchants."
		} else {
			for _, p := range rows[old.ID] {
				if p.Status == "Linked" || p.Status == "Not linked" {
					known[strings.ToLower(p.Merchant)] = true
				}
			}
		}
		list.charges(r, rows[r.ID], old, history, known)
		if history && s.comparable(old, rows[old.ID]) && s.comparable(r, rows[r.ID]) {
			list.spending(old, r, rows[old.ID], rows[r.ID])
		}
	}
}

func (list *reviewList) charges(r Record, rows []posting, old Record, history bool, known map[string]bool) {
	type match struct {
		date, name string
		cents      int64
	}
	groups := map[match][]findingSource{}
	unresolved := map[match]bool{}
	for i, p := range rows {
		if !slices.Contains([]string{"Linked", "Not linked", "Possible duplicate"}, p.Status) || p.Cents <= 0 {
			continue
		}
		name := strings.ToLower(p.Merchant)
		key := match{p.Date, name, p.Cents}
		src := sourceFor(r, p)
		groups[key] = append(groups[key], src)
		if p.Status == "Possible duplicate" {
			unresolved[key] = true
		}
		raw := r.Evidence.Charges[i].Merchant
		switch {
		case interestLine.MatchString(raw):
			list.flag("Interest", "The posted description includes interest or finance charge. Check the original statement.", src)
		case feeLine.MatchString(raw):
			list.flag("Fee", "The original posted description mentions a fee. Verify it with the statement.", src)
		case history && !known[name]:
			list.flag("Unfamiliar merchant", "Not seen in this account’s previous covered month.", src, findingSource{ID: old.ID, Label: "Compared with " + old.Values["Period"]})
			known[name] = true
		}
	}
	for key := range unresolved {
		items := groups[key]
		if len(items) > 1 {
			slices.SortFunc(items, func(a, b findingSource) int { return strings.Compare(a.Ref, b.Ref) })
			list.flag("Possible duplicate", "Same merchant, posting date and amount, different references. Check before linking.", items...)
		}
	}
}

func (list *reviewList) spending(old, r Record, before, after []posting) {
	type group struct {
		total   int64
		sources []findingSource
	}
	byCategory := func(bill Record, rows []posting) map[string]group {
		out := map[string]group{}
		for _, p := range rows {
			if p.Status == "Linked" {
				g := out[p.Category]
				g.total += p.Cents
				g.sources = append(g.sources, sourceFor(bill, p))
				out[p.Category] = g
			}
		}
		return out
	}
	prior := byCategory(old, before)
	for name, g := range byCategory(r, after) {
		prev := prior[name]
		delta := g.total - prev.total
		if prev.total > 0 && delta >= 2500 && delta*2 >= prev.total {
			sources := []findingSource{{ID: r.ID, Label: name}}
			sources = append(sources, g.sources...)
			sources = append(sources, prev.sources...)
			list.flag("Spending increase", fmt.Sprintf("%s rose from $%s to $%s. At least $25 and 50%% more than the prior month.", name, money(prev.total), money(g.total)), sources...)
		}
	}
}

func (list *reviewList) local(s State, today string) {
	loans := func(rows []Record) {
		for _, r := range rows {
			if _, ok := r.Values["Returned"]; !ok || r.Values["Returned"] == "true" {
				continue
			}
			due := r.Values["Due date"]
			if due == "" {
				list.Gaps[r.ID] = "Missing due date · cannot check this loan."
				continue
			}
			start := r.Values["Borrowed date"]
			if start == "" {
				start = r.Values["Loan date"]
			}
			if start != "" && daysApart(start, due) > 30 {
				list.flag("Long loan", "More than 30 days from borrowing to the due date.", findingSource{ID: r.ID, Label: start + " → " + due})
			} else if daysApart(due, today) > 30 {
				list.flag("Long overdue loan", "Not marked returned more than 30 days after the due date.", findingSource{ID: r.ID, Label: "Due " + due})
			}
		}
	}
	loans(s.Records)
	loans(s.Children["Loans"])
	if !strings.Contains(strings.ToLower(s.Active.Collection), "project") {
		return
	}
	for _, r := range s.Records {
		if r.Values["Completed"] == "true" || strings.EqualFold(r.Values["Status"], "completed") {
			continue
		}
		last, id := r.Values["Last activity"], r.ID
		missing := false
		for _, session := range s.Children["Sessions"] {
			if session.Parent != r.ID {
				continue
			}
			date := session.Values["Date"]
			if date == "" {
				missing = true
			}
			if date > last && date <= today {
				last, id = date, session.ID
			}
		}
		if missing || last == "" {
			list.Gaps[r.ID] = "Insufficient history · check session dates before assessing inactivity."
		} else if daysApart(last, today) > 30 {
			list.flag("Inactive project", "No recorded activity in over 30 days. Unrecorded work may be missing.", findingSource{ID: r.ID, Label: "Project"}, findingSource{ID: id, Label: "Last recorded activity · " + last})
		}
	}
}

func daysApart(from, to string) int {
	a, err := time.Parse(time.DateOnly, from)
	b, e := time.Parse(time.DateOnly, to)
	if err != nil || e != nil {
		return 0
	}
	return int(b.Sub(a).Hours() / 24)
}
