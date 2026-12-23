package beeper

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"unicode"
)

// What a person reads about an account whose link does not work.
const (
	problemAttention = "Needs attention in Beeper"
	problemOff       = "Off in Beeper"
	problemGone      = "Not linked in Beeper now"
)

// foundAccount is one app linked in Beeper: an ID, a name to show, and what is
// wrong with its link. The phone number and address Beeper also reports are
// not taken.
type foundAccount struct {
	id      string
	name    string
	problem string
}

type reportedAccount struct {
	AccountID string `json:"accountID"`
	Network   string `json:"network"`
	Status    string `json:"status"`
	Bridge    struct {
		Type string `json:"type"`
	} `json:"bridge"`
	User struct {
		FullName string `json:"fullName"`
		Username string `json:"username"`
	} `json:"user"`
}

// accounts lists the apps linked in Beeper.
func (c *Client) accounts(ctx context.Context, credential Credential) ([]foundAccount, error) {
	got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodGet, path: "/v1/accounts", credential: &credential})
	if err != nil {
		return nil, err
	}
	if got.status == http.StatusUnauthorized {
		return nil, ErrTokenRefused
	}
	var listed []reportedAccount
	if !got.ok() || json.Unmarshal(got.body, &listed) != nil || listed == nil {
		return nil, ErrUnexpected
	}
	return nameAccounts(listed), nil
}

// nameAccounts names each account by its app, and by Beeper's own name for it
// too when two share an app.
func nameAccounts(listed []reportedAccount) []foundAccount {
	perApp := map[string]int{}
	for _, account := range listed {
		perApp[appName(account)]++
	}
	out := make([]foundAccount, 0, len(listed))
	used := map[string]int{}
	for _, account := range listed {
		if account.AccountID == "" {
			continue
		}
		name := appName(account)
		if own := ownName(account); own != "" && perApp[name] > 1 {
			name += " (" + own + ")"
		}
		used[name]++
		if n := used[name]; n > 1 {
			name = fmt.Sprintf("%s %d", name, n)
		}
		out = append(out, foundAccount{id: account.AccountID, name: name, problem: linkProblem(account.Status)})
	}
	return out
}

func appName(account reportedAccount) string {
	if name := cleanName(account.Network); name != "" {
		return name
	}
	// Beeper leaves the app out when it does not know it; the kind of link
	// ("local-whatsapp") still says which one it is.
	kind := []rune(cleanName(strings.TrimPrefix(account.Bridge.Type, "local-")))
	if len(kind) == 0 {
		return "Unknown app"
	}
	kind[0] = unicode.ToUpper(kind[0])
	return string(kind)
}

// ownName is Beeper's name for the account, unless that is a phone number or
// an address, which Ori does not keep.
func ownName(account reportedAccount) string {
	for _, candidate := range []string{account.User.FullName, account.User.Username} {
		if name := cleanName(candidate); name != "" && !looksPrivate(name) {
			return name
		}
	}
	return ""
}

func looksPrivate(name string) bool {
	digits := 0
	for _, r := range name {
		if unicode.IsDigit(r) {
			digits++
		}
	}
	return strings.Contains(name, "@") || digits >= 5
}

// cleanName makes another person's text one short line. Marks that turn the
// reading direction around are dropped: they could make one name look like
// another.
func cleanName(name string) string {
	name = strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, name)
	name = strings.Join(strings.FieldsFunc(name, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }), " ")
	if runes := []rune(name); len(runes) > 60 {
		return string(runes[:60]) + "…"
	}
	return name
}

func linkProblem(status string) string {
	switch status {
	case "connection_required", "reconnect_required", "attention_required", "disconnected":
		return problemAttention
	case "disabled":
		return problemOff
	default:
		return ""
	}
}
