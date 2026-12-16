package workspaceapp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type fakeBridge func(*http.Request) *http.Response

func (f fakeBridge) RoundTrip(r *http.Request) (*http.Response, error) { return f(r), nil }
func bridgeResponse(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
}

const fakeAccess = "https://fiction:fiction-only@beta-bridge.simplefin.org/simplefin"

func setupToken(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func TestBridgeOnlyClaimAndAccounts(t *testing.T) {
	const root = "https://beta-bridge.simplefin.org/simplefin"
	calls := 0
	b := bridge{fakeBridge(func(r *http.Request) *http.Response {
		calls++
		if r.URL.User != nil || r.Host != "beta-bridge.simplefin.org" {
			t.Fatal("unexpected destination")
		}
		if r.Method == "POST" {
			if r.Header.Get("Authorization") != "" || r.URL.Path != "/simplefin/claim/fiction" {
				t.Fatal("wrong claim")
			}
			return bridgeResponse(200, fakeAccess)
		}
		q := r.URL.Query()
		if _, _, ok := r.BasicAuth(); !ok || r.Method != "GET" || r.URL.Path != "/simplefin/accounts" || q.Get("version") != "2" {
			t.Fatal("wrong read")
		}
		if calls == 2 && q.Get("balances-only") != "1" || calls == 3 && (len(q["account"]) != 2 || q.Get("pending") != "1" || q.Get("start-date") != "123") {
			t.Fatal("wrong filters")
		}
		return bridgeResponse(200, `{"errlist":[],"accounts":[],"connections":[]}`)
	})}
	for _, raw := range []string{"123456", fakeAccess, "https://evil.invalid/simplefin/claim/x", root + "/claim/../x", root + "/claim/a#x", root + "/claim/%78", root + "/claim/x?q", strings.Replace(root, "https:", "http:", 1) + "/claim/x"} {
		if _, problem := b.claim(t.Context(), setupToken(raw)); problem != invalidSetup {
			t.Fatal("bad token accepted")
		}
	}
	access, problem := b.claim(t.Context(), setupToken(root+"/claim/fiction"))
	if problem != "" || access != fakeAccess {
		t.Fatal("failed claim")
	}
	for _, ids := range [][]string{nil, {"a", "b"}} {
		if _, problem := b.accounts(t.Context(), access, ids, time.Unix(90*86400+123, 0)); problem != "" {
			t.Fatal(problem)
		}
	}
	if calls != 3 {
		t.Fatal(calls)
	}
}

func TestBridgeRejectsRedirectsAndTranslatesErrors(t *testing.T) {
	for status, want := range map[int]string{401: revoked, 403: revoked, 429: limited, 302: interrupted, 500: interrupted, 200: revoked} {
		calls := 0
		b := bridge{fakeBridge(func(*http.Request) *http.Response {
			calls++
			res := bridgeResponse(status, `{"errlist":[{"code":"gen.auth","msg":"secret"}]}`)
			res.Header.Set("Location", "https://evil.invalid")
			return res
		})}
		if _, problem := b.accounts(t.Context(), fakeAccess, nil, time.Now()); problem != want || calls != 1 {
			t.Fatal(status, problem, calls)
		}
	}
}

func TestBridgeRefusesMisplacedGrantsAndMalformedRejections(t *testing.T) {
	for _, host := range []string{"beta-bridge.simplefin.org", "bridge.simplefin.org"} {
		if !forbiddenGoal("Please design " + setupToken("https://"+host+"/simplefin/claim/fiction")) {
			t.Fatal("token could reach design model")
		}
	}
	b := bridge{fakeBridge(func(*http.Request) *http.Response {
		return bridgeResponse(200, `{"accounts":[{"balance":123}],"errlist":[{"code":"gen.auth"}]}`)
	})}
	if _, problem := b.accounts(t.Context(), fakeAccess, nil, time.Now()); problem != revoked {
		t.Fatal("ignored rejection")
	}
}

func TestSourceVaultIsolation(t *testing.T) {
	h, c := fixture(t)
	ctx, _ := h.Vault.WorkspaceView(t.Context(), c.Vault)
	store := func(ctx context.Context, owner, ws, created string, data []byte) ([]byte, int64, error) {
		return h.Vault.WorkspaceSource(ctx, c.Vault, owner, ws, created, 0, data)
	}
	if _, _, err := store(ctx, "local", "one", "first", []byte(fakeAccess)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store(ctx, "local", "one", "first", []byte("replace")); err == nil {
		t.Fatal("missed CAS")
	}
	for _, args := range [][3]string{{"other", "one", "first"}, {"local", "two", "first"}, {"local", "one", "second"}} {
		if b, n, err := store(ctx, args[0], args[1], args[2], nil); err != nil || n != 0 || len(b) != 0 {
			t.Fatal("cross-scope read")
		}
	}
	if _, n, e := h.Vault.WorkspaceApp(ctx, c.Vault, "local", "one", 0, nil); e != nil || n != 0 {
		t.Fatal("source in app")
	}
	s := sourceSession{h: h, grant: sourceGrant{Access: fakeAccess, Bindings: []sourceBinding{{Account: "secret-id"}}}}
	b, _ := json.Marshal(s.status())
	if strings.Contains(string(b), "secret-id") || strings.Contains(string(b), "fiction") {
		t.Fatal("credentials in projection")
	}
	sealed, e := h.Vault.WorkspaceSourceReview(ctx, c.Vault, "a", []byte(fakeAccess), false)
	if e != nil || strings.Contains(string(sealed), "fiction") {
		t.Fatal("review not sealed")
	}
	if _, e = h.Vault.WorkspaceSourceReview(ctx, c.Vault, "b", sealed, true); e == nil {
		t.Fatal("review moved")
	}
	if e = h.Vault.Lock(ctx, c.Vault); e != nil {
		t.Fatal(e)
	}
	if _, _, err := store(ctx, "local", "one", "first", nil); err == nil {
		t.Fatal("locked read")
	}
	if e = h.Vault.Unlock(ctx, c.Vault, "fixture-only-password"); e != nil {
		t.Fatal(e)
	}
	if _, e = h.Vault.WorkspaceSourceReview(ctx, c.Vault, "a", sealed, true); e == nil {
		t.Fatal("stale epoch")
	}
}
