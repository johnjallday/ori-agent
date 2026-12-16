package workspaceapp

import (
	"errors"
	"regexp"
	"slices"
)

// Never retain prose, account identifiers or instructions as a deferred need.
// Alternate labels let the owner narrow the request without storing values.
type need struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Status string `json:"status"`
}

type needDescription struct {
	need
	Records bool     `json:"records,omitempty"`
	Offer   string   `json:"offer,omitempty"`
	Labels  []string `json:"labels"`
	Gap     string   `json:"gap"`
}

var spendingChart = regexp.MustCompile(`\b(?:(?:spend\w*|expenses?|categor\w*|transactions?) (?:\w+ ){0,4}(?:charts?|graphs?|breakdown|by categor\w*)|(?:charts?|graphs?|plot|breakdown) (?:\w+ ){0,5}(?:spend\w*|expenses?|categor\w*|transactions?))\b`)

var limits = []struct {
	id     string
	match  *regexp.Regexp
	labels []string
	gap    string
}{
	{"bank", regexp.MustCompile(`\b(?:bank(?:ing)? (?:sync|feed|connection|connectivity|integration|sign.in)|live (?:bank|accounts?)|(?:link|connect|sync|import|pull|fetch|download)\w* (?:\w+ ){0,4}(?:banks?|accounts?))\b`),
		[]string{"Live bank connection", "Read-only balance sync", "Automatic statement retrieval"},
		"Direct bank sign-in and automatic sync are unavailable. Enter statements manually or configure accounts and review optional SimpleFIN Bridge reads in Sources & privacy."},
	{"spending", spendingChart,
		[]string{"Category spending chart", "Monthly spending by category", "Compare category spending"},
		"A spending chart needs categorized transactions, not balances. After approving statement review, open Still wanted to review manual transaction entry."},
	{"weekly", regexp.MustCompile(`\b(?:weekly|(?:each|every) week)\b`),
		[]string{"Weekly review", "Weekly reminders"},
		"Only daily and monthly reminders are available. Review manually; reminders stay off."},
}

func (b *brief) rememberGaps(text string) bool {
	found := false
	for _, limit := range limits {
		if !limit.match.MatchString(text) {
			continue
		}
		found = true
		i := slices.IndexFunc(b.Needs, func(n need) bool { return n.ID == limit.id })
		if i < 0 {
			b.Needs = append(b.Needs, need{limit.id, limit.labels[0], "Open"})
		} else if b.Needs[i].Status == "Resolved" {
			b.Needs[i].Status = "Open"
		}
	}
	return found
}

func describeNeeds(needs []need) []needDescription {
	var out []needDescription
	for _, n := range needs {
		for _, limit := range limits {
			if limit.id == n.ID {
				out = append(out, needDescription{need: n, Labels: limit.labels, Gap: limit.gap})
			}
		}
	}
	return out
}

func editNeed(needs []need, change *need) ([]need, error) {
	if change == nil {
		return needs, nil
	}
	for i, item := range describeNeeds(needs) {
		if change.ID != item.ID {
			continue
		}
		if change.Status == "Forget" {
			return slices.Delete(needs, i, i+1), nil
		}
		if !slices.Contains(item.Labels, change.Title) || !slices.Contains([]string{"Open", "Later", "Resolved"}, change.Status) {
			break
		}
		needs[i] = *change
		return needs, nil
	}
	return nil, errors.New("choose a listed need and a supported description")
}
