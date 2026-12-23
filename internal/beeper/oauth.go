package beeper

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

// Sign-in as Beeper Desktop offers it: a public client with PKCE, the scope
// "read" (a Send press asks for "read write"), and an answer that comes back
// through the person's browser. The paths are the ones measured on Beeper
// Desktop 4.3.448; Ori takes none from Beeper's own list, so no answer of
// Beeper's can send it elsewhere.
//
// There is no code here for POST /oauth/authorize/callback, the press on
// Beeper's page. That press is the person's.
const (
	registerPath  = "/oauth/register"
	authorizePath = "/oauth/authorize"
	tokenPath     = "/oauth/token" // #nosec G101 -- a route of Beeper's, not a credential
	userinfoPath  = "/oauth/userinfo"
	revokePath    = "/oauth/revoke"

	scopeRead = "read"
	formType  = "application/x-www-form-urlencoded"
)

// randomText is 256 bits as text: a state, or a PKCE verifier.
func randomText() string {
	raw := make([]byte, 32)
	_, _ = rand.Read(raw) // never fails: crypto/rand ends the program instead
	return base64.RawURLEncoding.EncodeToString(raw)
}

func challengeOf(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// register makes Ori known to Beeper as a public client. There is no secret;
// one that came back would be left unread.
func (c *Client) register(ctx context.Context, redirectURI, scope string) (string, error) {
	body, err := json.Marshal(map[string]any{
		"client_name":                "Ori",
		"redirect_uris":              []string{redirectURI},
		"grant_types":                []string{"authorization_code"},
		"response_types":             []string{"code"},
		"token_endpoint_auth_method": "none",
		"scope":                      scope,
	})
	if err != nil {
		return "", ErrUnexpected
	}
	got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodPost, path: registerPath, contentType: "application/json", body: body})
	if err != nil {
		return "", err
	}
	var registered struct {
		ClientID string `json:"client_id"`
	}
	if !got.ok() || json.Unmarshal(got.body, &registered) != nil || registered.ClientID == "" {
		return "", ErrUnexpected
	}
	return registered.ClientID, nil
}

// approvalPage is the address of Beeper's own page for one request. The page
// that asked opens it on the person's press; the server never does.
func (c *Client) approvalPage(r *approvalRequest) string {
	return c.target.Address() + authorizePath + "?" + url.Values{
		"response_type":         {"code"},
		"client_id":             {r.clientID},
		"redirect_uri":          {r.redirectURI},
		"scope":                 {r.scope},
		"state":                 {r.state},
		"code_challenge":        {challengeOf(r.verifier)},
		"code_challenge_method": {"S256"},
	}.Encode()
}

// exchange trades the approval's code for a token.
func (c *Client) exchange(ctx context.Context, clientID, redirectURI, code, verifier string) (Credential, error) {
	form := url.Values{
		"grant_type":    {"authorization_code"},
		"client_id":     {clientID},
		"redirect_uri":  {redirectURI},
		"code":          {code},
		"code_verifier": {verifier},
	}
	got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodPost, path: tokenPath, contentType: formType, body: []byte(form.Encode())})
	if err != nil {
		return Credential{}, err
	}
	var issued struct {
		AccessToken string `json:"access_token"`
	}
	if !got.ok() || json.Unmarshal(got.body, &issued) != nil || issued.AccessToken == "" {
		return Credential{}, ErrUnexpected
	}
	return Credential{Address: c.target.Address(), Token: issued.AccessToken}, nil
}

// tokenFacts is what Beeper reports about a token. EndsAt is zero when it
// names no end.
type tokenFacts struct {
	Scope  string
	EndsAt time.Time
}

// exactly holds only when Beeper names every scope of want and no other. Saying
// nothing is not reading only.
func (f tokenFacts) exactly(want string) bool {
	got, wanted := strings.Fields(f.Scope), strings.Fields(want)
	for _, scope := range got {
		if !slices.Contains(wanted, scope) {
			return false
		}
	}
	for _, scope := range wanted {
		if !slices.Contains(got, scope) {
			return false
		}
	}
	return true
}

func (c *Client) tokenFacts(ctx context.Context, credential Credential) (tokenFacts, error) {
	got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodGet, path: userinfoPath, credential: &credential})
	if err != nil {
		return tokenFacts{}, err
	}
	if got.status == http.StatusUnauthorized {
		return tokenFacts{}, ErrTokenRefused
	}
	var reported struct {
		Scope   string `json:"scope"`
		Expires int64  `json:"exp"` // Unix seconds
	}
	if !got.ok() || json.Unmarshal(got.body, &reported) != nil {
		return tokenFacts{}, ErrUnexpected
	}
	facts := tokenFacts{Scope: reported.Scope}
	if reported.Expires > 0 {
		facts.EndsAt = time.Unix(reported.Expires, 0).UTC()
	}
	return facts, nil
}

// revoke ends a token at Beeper. nil means Beeper confirmed it.
func (c *Client) revoke(ctx context.Context, clientID string, credential Credential) error {
	if credential.Token == "" || credential.Address != c.target.Address() {
		return ErrTokenRefused
	}
	form := url.Values{"token": {credential.Token}, "token_type_hint": {"access_token"}, "client_id": {clientID}}
	got, err := c.send(ctx, c.requestTimeout, request{method: http.MethodPost, path: revokePath, contentType: formType, body: []byte(form.Encode())})
	if err != nil {
		return err
	}
	if !got.ok() {
		return ErrUnexpected
	}
	return nil
}
