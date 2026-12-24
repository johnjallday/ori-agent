// Package standin plays the part of Beeper Desktop that Ori's Contacts station
// uses, with made-up accounts. It is for demos and tests, holds no real
// account, and is no part of the server.
//
// The routes and answers are those measured on Beeper Desktop 4.3.448 on
// 2026-12-22, and those of its public documentation. What neither describes
// (registration, the approval page's own form, revocation) follows the OAuth
// documents they are named after: RFC 7591, 6749, 7636 and 7009.
//
// The chat and message routes (chats.go) follow Beeper's public reference where
// nobody measured them: paging by cursor, one chat, one message and its status.
//
// Its own page, at /standin, shows every token it gave and every message it was
// given to send, and changes how it answers.
package standin

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html/template"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// DesktopPort is where the real Beeper Desktop listens. The stand-in never does.
const DesktopPort = "23373"

// Account is one made-up linked app.
type Account struct {
	ID, App, Kind, FullName, Phone, Status string
	Linked                                 bool
}

// Token is one token the stand-in gave.
type Token struct {
	Number  int
	Value   string
	Client  string
	Scope   string
	Ends    time.Time
	Revoked bool
	Ended   bool
}

// State says what became of the token.
func (t Token) State() string {
	switch {
	case t.Revoked:
		return "revoked"
	case t.Ended || !time.Now().Before(t.Ends):
		return "ended"
	default:
		return "works"
	}
}

type approval struct {
	client, redirect, state, challenge, scope string
}

type grant struct {
	approval
	granted string
}

// Beeper is the stand-in. The exported fields change how it answers.
type Beeper struct {
	mu sync.Mutex

	GiveWrite bool          // give more than was asked
	GiveOnly  string        // give exactly this, whatever was asked
	Nonsense  bool          // answer with something that is not Beeper's
	Slow      bool          // answer after a minute
	NoRevoke  bool          // refuse to revoke
	Life      time.Duration // how long a new token lasts

	LateSend   bool                      // take a message, then answer after a minute
	BrokenSend bool                      // take a message, then answer with an error page
	AnswerSend func(http.ResponseWriter) // answer a send with this, for tests
	SendsTo    string                    // say that a message went to this chat
	RefuseSend bool                      // refuse every message, as for a chat that is gone
	SendStatus string                    // what became of a message: SUCCESS, PENDING, FAIL_PERMANENT, or not said

	HoldActivity bool     // a send leaves the chat's last activity as it was
	NoMessages   bool     // has no route that lists a chat's messages
	OldestFirst  bool     // gives a page of messages the other way round
	Uncountable  []string // chats, by title, whose messages it cannot list
	// ChatsRead runs when a page of the chat list is on its way out.
	ChatsRead func()

	Numbers      map[string]string // each made-up person's number, by name
	NoContacts   bool              // cannot list an account's contacts
	ContactsPage int               // gives no more contacts than this at a time
	MoreContacts []map[string]any  // further items of every contact list

	accounts  []Account
	chats     []Chat
	sent      []Sent
	clients   map[string]string // client ID -> redirect URI
	approvals map[string]approval
	grants    map[string]grant
	tokens    []*Token
	requests  []string
}

// New returns a stand-in with five linked apps: two of them Telegram, one
// whose link is broken.
func New() *Beeper {
	return &Beeper{
		Life: 30 * 24 * time.Hour,
		accounts: []Account{
			{ID: "local-whatsapp_ba_robin", App: "WhatsApp", Kind: "local-whatsapp", FullName: "Robin Vale", Phone: "+1 555 0100", Status: "connected", Linked: true},
			{ID: "local-signal_ba_robin", App: "Signal", Kind: "local-signal", FullName: "Robin Vale", Phone: "+1 555 0100", Status: "connected", Linked: true},
			{ID: "local-telegram_ba_robin", App: "Telegram", Kind: "local-telegram", FullName: "Robin Vale", Phone: "+1 555 0100", Status: "connected", Linked: true},
			{ID: "local-telegram_ba_studio", App: "Telegram", Kind: "local-telegram", FullName: "Vale Studio", Phone: "+1 555 0142", Status: "connected", Linked: true},
			{ID: "local-instagram_ba_robin", App: "Instagram", Kind: "local-instagram", FullName: "Robin Vale", Status: "reconnect_required", Linked: true},
		},
		chats:      madeUpChats(),
		Numbers:    madeUpNumbers(),
		SendStatus: "SUCCESS",

		clients:   map[string]string{},
		approvals: map[string]approval{},
		grants:    map[string]grant{},
	}
}

// Set changes the stand-in while it runs.
func (b *Beeper) Set(change func(b *Beeper)) {
	b.mu.Lock()
	defer b.mu.Unlock()
	change(b)
}

// Tokens lists every token given so far.
func (b *Beeper) Tokens() []Token {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]Token, 0, len(b.tokens))
	for _, token := range b.tokens {
		out = append(out, *token)
	}
	return out
}

// Requests lists "METHOD /path" for every request to Beeper's own routes.
func (b *Beeper) Requests() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return slices.Clone(b.requests)
}

// EndTokens ends every token now, as when 30 days have passed or Ori was
// removed in Beeper.
func (b *Beeper) EndTokens() {
	b.Set(func(b *Beeper) {
		for _, token := range b.tokens {
			token.Ended = true
		}
	})
}

// Link links or unlinks an account; every account when id is empty.
func (b *Beeper) Link(id string, linked bool) {
	b.Set(func(b *Beeper) {
		for i := range b.accounts {
			if id == "" || b.accounts[i].ID == id {
				b.accounts[i].Linked = linked
			}
		}
	})
}

// Answer presses Allow or Don't allow for the approval page at address, and
// returns where Beeper sends the browser.
func (b *Beeper) Answer(address string, allow bool) (string, error) {
	page, err := url.Parse(address)
	if err != nil {
		return "", err
	}
	id, problem := b.ask(page.Query())
	if problem != "" {
		return "", fmt.Errorf("the approval page says: %s", problem)
	}
	return b.answer(id, allow)
}

// Handler serves Beeper's routes and the stand-in's own page.
func (b *Beeper) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/v1/info", http.StatusFound) })
	mux.HandleFunc("GET /v1/info", b.info)
	mux.HandleFunc("GET /v1/accounts", b.listAccounts)
	mux.HandleFunc("GET /v1/accounts/{account}/contacts/list", b.listContacts)
	mux.HandleFunc("GET /v1/chats", b.listChats)
	mux.HandleFunc("GET /v1/chats/{chat}", b.oneChat)
	mux.HandleFunc("POST /v1/chats/{chat}/messages", b.write)
	mux.HandleFunc("GET /v1/chats/{chat}/messages", b.listMessages)
	mux.HandleFunc("GET /v1/chats/{chat}/messages/{message}", b.oneMessage)
	mux.HandleFunc("POST /oauth/register", b.register)
	mux.HandleFunc("GET /oauth/authorize", b.approvalPage)
	mux.HandleFunc("POST /oauth/authorize/callback", b.pressed)
	mux.HandleFunc("POST /oauth/token", b.token)
	mux.HandleFunc("GET /oauth/userinfo", b.userinfo)
	mux.HandleFunc("POST /oauth/revoke", b.revoke)
	own := http.NewServeMux()
	own.HandleFunc("GET /standin", b.page)
	own.HandleFunc("POST /standin", b.control)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/standin") {
			own.ServeHTTP(w, r)
			return
		}
		b.mu.Lock()
		b.requests = append(b.requests, r.Method+" "+r.URL.Path)
		slow, nonsense := b.Slow, b.Nonsense
		b.mu.Unlock()
		if slow {
			select {
			case <-time.After(time.Minute):
			case <-r.Context().Done():
				return
			}
		}
		if nonsense {
			_, _ = w.Write([]byte("<h1>It works!</h1>"))
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func refuse(w http.ResponseWriter, status int, code, message string) {
	reply(w, status, map[string]string{"code": code, "message": message})
}

func (b *Beeper) info(w http.ResponseWriter, r *http.Request) {
	base := "http://" + r.Host
	reply(w, http.StatusOK, map[string]any{
		"app": map[string]string{"name": "Beeper", "version": "0.0.0-standin", "bundle_id": "test.standin.beeper"},
		"endpoints": map[string]any{"oauth": map[string]string{
			"authorization_endpoint": base + "/oauth/authorize",
			"registration_endpoint":  base + "/oauth/register",
			"revocation_endpoint":    base + "/oauth/revoke",
			"token_endpoint":         base + "/oauth/token",
			"userinfo_endpoint":      base + "/oauth/userinfo",
		}},
		"server": map[string]any{"base_url": base, "status": "running", "remote_access": false},
	})
}

// bearer finds the working token of a request.
func (b *Beeper) bearer(r *http.Request) *Token {
	value, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return nil
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, token := range b.tokens {
		if token.Value == value && token.State() == "works" {
			found := *token
			return &found
		}
	}
	return nil
}

func (b *Beeper) listAccounts(w http.ResponseWriter, r *http.Request) {
	if b.bearer(r) == nil {
		refuse(w, http.StatusUnauthorized, "UNAUTHORIZED", "Missing or invalid access token")
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	out := []map[string]any{}
	for _, account := range b.accounts {
		if !account.Linked {
			continue
		}
		user := map[string]any{"id": "@" + account.ID, "fullName": account.FullName, "isSelf": true}
		if account.Phone != "" {
			user["phoneNumber"] = account.Phone
		}
		out = append(out, map[string]any{
			"accountID": account.ID,
			"network":   account.App,
			"bridge":    map[string]string{"id": account.Kind, "type": account.Kind, "provider": "local"},
			"status":    account.Status,
			"user":      user,
		})
	}
	reply(w, http.StatusOK, out)
}

func (b *Beeper) register(w http.ResponseWriter, r *http.Request) {
	var asked struct {
		Name      string   `json:"client_name"`
		Redirects []string `json:"redirect_uris"`
		Method    string   `json:"token_endpoint_auth_method"`
	}
	if json.NewDecoder(r.Body).Decode(&asked) != nil || len(asked.Redirects) != 1 || !loopback(asked.Redirects[0]) || asked.Method != "none" {
		refuse(w, http.StatusBadRequest, "invalid_client_metadata", "Only a public client with one loopback redirect URI")
		return
	}
	id := "client-" + random()
	b.Set(func(b *Beeper) { b.clients[id] = asked.Redirects[0] })
	reply(w, http.StatusCreated, map[string]any{"client_id": id, "client_name": asked.Name, "redirect_uris": asked.Redirects, "token_endpoint_auth_method": "none"})
}

func loopback(address string) bool {
	parsed, err := url.Parse(address)
	return err == nil && parsed.Scheme == "http" && slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, parsed.Hostname())
}

// ask checks an approval request, and keeps it until it is answered.
func (b *Beeper) ask(query url.Values) (id, problem string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	redirect, known := b.clients[query.Get("client_id")]
	switch {
	case !known:
		return "", "This app is not known to Beeper."
	case query.Get("redirect_uri") != redirect:
		return "", "The answer would go somewhere else than the app registered."
	case query.Get("response_type") != "code" || query.Get("code_challenge_method") != "S256" || query.Get("code_challenge") == "":
		return "", "The request is incomplete."
	}
	id = random()
	b.approvals[id] = approval{
		client: query.Get("client_id"), redirect: redirect, state: query.Get("state"),
		challenge: query.Get("code_challenge"), scope: query.Get("scope"),
	}
	return id, ""
}

func (b *Beeper) answer(id string, allow bool) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	asked, ok := b.approvals[id]
	if !ok {
		return "", fmt.Errorf("this request was already answered")
	}
	delete(b.approvals, id)
	query := url.Values{"state": {asked.state}}
	if allow {
		code := "code-" + random()
		granted := asked.scope
		if b.GiveWrite {
			granted += " write admin"
		}
		if b.GiveOnly != "" {
			granted = b.GiveOnly
		}
		b.grants[code] = grant{approval: asked, granted: granted}
		query.Set("code", code)
	} else {
		query.Set("error", "access_denied")
		query.Set("error_description", "The user denied the request")
	}
	return asked.redirect + "?" + query.Encode(), nil
}

func (b *Beeper) approvalPage(w http.ResponseWriter, r *http.Request) {
	id, problem := b.ask(r.URL.Query())
	if problem != "" {
		w.WriteHeader(http.StatusBadRequest)
	}
	render(w, approvalTemplate, map[string]string{"ID": id, "Problem": problem, "Scope": strings.Join(strings.Fields(r.URL.Query().Get("scope")), " and ")})
}

func (b *Beeper) pressed(w http.ResponseWriter, r *http.Request) {
	to, err := b.answer(r.PostFormValue("request"), r.PostFormValue("answer") == "allow")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	http.Redirect(w, r, to, http.StatusSeeOther) // #nosec G710 -- a registered loopback address, checked in register
}

func (b *Beeper) token(w http.ResponseWriter, r *http.Request) {
	if r.PostFormValue("client_secret") != "" {
		refuse(w, http.StatusBadRequest, "invalid_client", "A public client has no secret")
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	code := r.PostFormValue("code")
	given, ok := b.grants[code]
	delete(b.grants, code)
	sum := sha256.Sum256([]byte(r.PostFormValue("code_verifier")))
	if !ok || r.PostFormValue("grant_type") != "authorization_code" || r.PostFormValue("client_id") != given.client ||
		r.PostFormValue("redirect_uri") != given.redirect || base64.RawURLEncoding.EncodeToString(sum[:]) != given.challenge {
		reply(w, http.StatusBadRequest, map[string]string{"error": "invalid_grant"})
		return
	}
	token := &Token{Number: len(b.tokens) + 1, Value: "standin-token-" + random(), Client: given.client, Scope: given.granted, Ends: time.Now().Add(b.Life)}
	b.tokens = append(b.tokens, token)
	// It says what was asked for, so only userinfo tells what was given.
	reply(w, http.StatusOK, map[string]any{"access_token": token.Value, "token_type": "Bearer", "scope": given.scope, "expires_in": int(b.Life.Seconds()) - 1})
}

func (b *Beeper) userinfo(w http.ResponseWriter, r *http.Request) {
	token := b.bearer(r)
	if token == nil {
		refuse(w, http.StatusUnauthorized, "UNAUTHORIZED", "Missing or invalid access token")
		return
	}
	reply(w, http.StatusOK, map[string]any{
		"sub": fmt.Sprintf("token-%d", token.Number), "client_id": token.Client, "scope": token.Scope,
		"exp": token.Ends.Unix(), "iat": time.Now().Unix(), "token_use": "access",
	})
}

func (b *Beeper) revoke(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.NoRevoke {
		refuse(w, http.StatusInternalServerError, "INTERNAL", "Could not revoke")
		return
	}
	for _, token := range b.tokens {
		if token.Value == r.PostFormValue("token") {
			token.Revoked = true
		}
	}
	w.WriteHeader(http.StatusOK)
}

func (b *Beeper) page(w http.ResponseWriter, _ *http.Request) {
	tokens := b.Tokens()
	b.mu.Lock()
	view := map[string]any{
		"Tokens": tokens, "Accounts": slices.Clone(b.accounts),
		"GiveWrite": b.GiveWrite, "Nonsense": b.Nonsense, "Slow": b.Slow, "NoRevoke": b.NoRevoke,
		"LateSend": b.LateSend, "BrokenSend": b.BrokenSend, "RefuseSend": b.RefuseSend, "SendStatus": b.SendStatus,
		"NoMessages": b.NoMessages, "NoContacts": b.NoContacts, "HoldActivity": b.HoldActivity,
		"Sent": slices.Clone(b.sent),
	}
	b.mu.Unlock()
	render(w, ownTemplate, view)
}

func (b *Beeper) control(w http.ResponseWriter, r *http.Request) {
	id := r.PostFormValue("id")
	switch r.PostFormValue("do") {
	case "end":
		b.EndTokens()
	case "write":
		b.Set(func(b *Beeper) { b.GiveWrite = !b.GiveWrite })
	case "nonsense":
		b.Set(func(b *Beeper) { b.Nonsense = !b.Nonsense })
	case "slow":
		b.Set(func(b *Beeper) { b.Slow = !b.Slow })
	case "norevoke":
		b.Set(func(b *Beeper) { b.NoRevoke = !b.NoRevoke })
	case "latesend":
		b.Set(func(b *Beeper) { b.LateSend = !b.LateSend })
	case "brokensend":
		b.Set(func(b *Beeper) { b.BrokenSend = !b.BrokenSend })
	case "refusesend":
		b.Set(func(b *Beeper) { b.RefuseSend = !b.RefuseSend })
	case "nomessages":
		b.Set(func(b *Beeper) { b.NoMessages = !b.NoMessages })
	case "nocontacts":
		b.Set(func(b *Beeper) { b.NoContacts = !b.NoContacts })
	case "holdactivity":
		b.Set(func(b *Beeper) { b.HoldActivity = !b.HoldActivity })
	case "sendstatus":
		b.Set(func(b *Beeper) {
			if b.SendStatus == "SUCCESS" {
				b.SendStatus = "FAIL_PERMANENT"
			} else {
				b.SendStatus = "SUCCESS"
			}
		})
	case "unlink":
		b.Link(id, false)
	case "link":
		b.Link(id, true)
	default:
		http.Error(w, "unknown control", http.StatusBadRequest)
		return
	}
	http.Redirect(w, r, "/standin", http.StatusSeeOther)
}

// Listen opens the stand-in's port on this computer only, and never Beeper's.
func Listen(port string) (net.Listener, error) {
	listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", port))
	if err != nil {
		return nil, err
	}
	if _, got, _ := net.SplitHostPort(listener.Addr().String()); got == DesktopPort {
		_ = listener.Close()
		return nil, fmt.Errorf("port %s belongs to the real Beeper", DesktopPort)
	}
	return listener, nil
}

func random() string {
	raw := make([]byte, 12)
	_, _ = rand.Read(raw)
	return base64.RawURLEncoding.EncodeToString(raw)
}

func render(w http.ResponseWriter, page *template.Template, view any) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = page.Execute(w, view)
}

const pageHead = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Stand-in Beeper</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 20px}button{font:inherit;padding:6px 12px;margin:2px}table{border-collapse:collapse}td,th{padding:4px 12px 4px 0;text-align:left}</style>`

var approvalTemplate = template.Must(template.New("approval").Parse(pageHead + `
<h1>Stand-in Beeper</h1>
{{if .Problem}}<p role="alert">{{.Problem}}</p>{{else}}
<p><strong>Ori</strong> asks for access to Beeper: <strong>{{.Scope}}</strong></p>
<form method="post" action="/oauth/authorize/callback"><input type="hidden" name="request" value="{{.ID}}">
<button name="answer" value="allow">Approve</button> <button name="answer" value="deny">Deny</button></form>{{end}}`))

var ownTemplate = template.Must(template.New("own").Parse(pageHead + `
<h1>Stand-in Beeper</h1>
<h2>Tokens given</h2>
{{if .Tokens}}<table><tr><th>Token</th><th>May</th><th>State</th></tr>{{range .Tokens}}<tr><td>{{.Number}}</td><td>{{.Scope}}</td><td data-token-state>{{.State}}</td></tr>{{end}}</table>{{else}}<p>None yet.</p>{{end}}
<form method="post" action="/standin">
<h2>Answers</h2>
<button name="do" value="end">End every token now</button><br>
<button name="do" value="write">Give more than asked: {{if .GiveWrite}}on{{else}}off{{end}}</button>
<button name="do" value="norevoke">Refuse to revoke: {{if .NoRevoke}}on{{else}}off{{end}}</button>
<button name="do" value="nonsense">Answer nonsense: {{if .Nonsense}}on{{else}}off{{end}}</button>
<button name="do" value="slow">Be slow: {{if .Slow}}on{{else}}off{{end}}</button><br>
<button name="do" value="latesend">Answer a send late: {{if .LateSend}}on{{else}}off{{end}}</button>
<button name="do" value="brokensend">Break after a send: {{if .BrokenSend}}on{{else}}off{{end}}</button>
<button name="do" value="refusesend">Refuse a send: {{if .RefuseSend}}on{{else}}off{{end}}</button>
<button name="do" value="sendstatus">The app says: {{.SendStatus}}</button><br>
<button name="do" value="nomessages">Refuse to list messages: {{if .NoMessages}}on{{else}}off{{end}}</button>
<button name="do" value="nocontacts">Refuse to list contacts: {{if .NoContacts}}on{{else}}off{{end}}</button>
<button name="do" value="holdactivity">Keep a chat’s date after a send: {{if .HoldActivity}}on{{else}}off{{end}}</button>
</form>
<h2>Messages it was given to send</h2>
{{if .Sent}}<ol>{{range .Sent}}<li data-sent>To {{.Title}}: {{.Text}}</li>{{end}}</ol>{{else}}<p data-none-sent>None.</p>{{end}}
<h2>Linked apps</h2>
{{range .Accounts}}<form method="post" action="/standin"><input type="hidden" name="id" value="{{.ID}}">{{.App}}, {{.FullName}} ({{.Status}})
<button name="do" value="{{if .Linked}}unlink{{else}}link{{end}}">{{if .Linked}}Unlink{{else}}Link{{end}}</button></form>{{end}}`))
