package workspaceapp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Only the two resources in Bridge's developer guide. A setup token is
// untrusted input, not permission to contact an arbitrary SimpleFIN server.
type bridge struct{ transport http.RoundTripper }

// The sourcefixture build substitutes a closed, fictional transport only.
var defaultBridge bridge

const (
	invalidSetup = "Use a SimpleFIN Bridge setup token, never a bank password, MFA code or access URL."
	claimFailed  = "Setup failed. The token may be compromised or already used. Disable it at SimpleFIN Bridge before trying again."
	revoked      = "Bridge rejected this grant. All reads stopped. Reconnect with a new setup token."
	interrupted  = "Read interrupted. Coverage unknown. Try again later."
	limited      = "Bridge refresh limit reached. Wait for the quota to refill."
	unavailable  = "Institution unavailable or account missing. Check access at Bridge."
)

var claimPath = regexp.MustCompile(`^/simplefin/claim/[a-zA-Z0-9_=-]+$`)

func bridgeURL(raw string, claim bool) (*url.URL, bool) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || (u.Host != "bridge.simplefin.org" && u.Host != "beta-bridge.simplefin.org") || u.RawPath != "" || strings.ContainsAny(raw, "?#") {
		return nil, false
	}
	if claim {
		return u, u.User == nil && claimPath.MatchString(u.Path)
	}
	password, ok := u.User.Password()
	return u, ok && password != "" && u.User.Username() != "" && !strings.Contains(u.User.Username(), ":") && u.Path == "/simplefin"
}

func (b bridge) request(ctx context.Context, method, endpoint string, user *url.Userinfo, limit int64) ([]byte, int) {
	// Do not forward Basic auth, follow redirects or propagate transport
	// errors: even a timeout error can include the complete claim URL.
	client := http.Client{Transport: b.transport, Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, nil)
	if err != nil {
		return nil, 0
	}
	if user != nil {
		password, _ := user.Password()
		req.SetBasicAuth(user.Username(), password)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, 0
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return nil, res.StatusCode
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, 0
	}
	return data, res.StatusCode
}

func (b bridge) claim(ctx context.Context, token string) (string, string) {
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(token))
	u, ok := bridgeURL(string(decoded), true)
	if err != nil || !ok || len(token) > 4096 {
		return "", invalidSetup
	}
	body, _ := b.request(ctx, http.MethodPost, u.String(), nil, 4096)
	access := strings.TrimSpace(string(body))
	if _, ok := bridgeURL(access, false); !ok {
		return "", claimFailed
	}
	return access, ""
}

type bridgeConnection struct {
	ID   string `json:"conn_id"`
	Name string `json:"name"`
}
type bridgeSet struct {
	Connections []bridgeConnection `json:"connections"`
	Accounts    []bridgeAccount    `json:"accounts"`
	Errors      []struct {
		Code       string `json:"code"`
		Connection string `json:"conn_id"`
		Account    string `json:"account_id"`
	} `json:"errlist"`
	Legacy []string `json:"errors"`
}
type bridgeAccount struct {
	ID           string              `json:"id"`
	Connection   string              `json:"conn_id"`
	Name         string              `json:"name"`
	Currency     string              `json:"currency"`
	Balance      string              `json:"balance"`
	AsOf         int64               `json:"balance-date"`
	Transactions []bridgeTransaction `json:"transactions"`
}
type bridgeTransaction struct {
	ID          string `json:"id"`
	Amount      string `json:"amount"`
	Posted      int64  `json:"posted"`
	Transacted  int64  `json:"transacted_at"`
	Description string `json:"description"`
	Pending     bool   `json:"pending"`
}

// GET /accounts?version=2 identifies distinct logins at one institution.
// Discovery asks for no transactions. Refresh overlaps the full available
// window; account filters are an optimization, never a local authorization.
func (b bridge) accounts(ctx context.Context, access string, ids []string, now time.Time) (bridgeSet, string) {
	u, ok := bridgeURL(access, false)
	if !ok {
		return bridgeSet{}, revoked
	}
	q := url.Values{"version": {"2"}}
	if len(ids) == 0 {
		q.Set("balances-only", "1")
	} else {
		q["account"] = ids
		q.Set("pending", "1")
		q.Set("start-date", strconv.FormatInt(now.Unix()-90*86400, 10))
		q.Set("end-date", strconv.FormatInt(now.Unix(), 10))
	}
	data, status := b.request(ctx, http.MethodGet, "https://"+u.Host+"/simplefin/accounts?"+q.Encode(), u.User, 8<<20)
	switch status {
	case 401, 403:
		return bridgeSet{}, revoked
	case 402:
		return bridgeSet{}, "Check your subscription at SimpleFIN Bridge."
	case 429:
		return bridgeSet{}, limited
	}
	var set bridgeSet
	// A structured rejection remains authoritative even when an unrelated
	// account field is malformed. Never restore that credential on parse error.
	decodeErr := json.Unmarshal(data, &set)
	for _, e := range set.Errors {
		if e.Code == "gen.auth" {
			return bridgeSet{}, revoked
		}
	}
	if decodeErr != nil {
		return bridgeSet{}, interrupted
	}
	if set.Errors == nil || set.Accounts == nil || set.Connections == nil || len(set.Legacy) > 0 && len(set.Errors) == 0 {
		return bridgeSet{}, "Incomplete Bridge response. Check connection and quota at Bridge."
	}
	return set, ""
}

func (s bridgeSet) gap(connection, id string) string {
	for _, e := range s.Errors {
		if e.Connection != "" && e.Connection != connection || e.Account != "" && e.Account != id {
			continue
		}
		switch e.Code {
		case "con.auth":
			return "Reauthorize this institution at Bridge."
		case "act.missingdata":
			return "Transactions incomplete. Try again later."
		default:
			return unavailable
		}
	}
	return ""
}
