package outsidefetch

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const (
	fixtureSecret = "s3cret-value-123"
	otherHost     = "other.example.org"
)

// keyedFixture serves two declared hosts from one test server. The test
// certificate names only example.com, so the client verifies every host
// against that name; the Host header still says which host was asked.
func keyedFixture(t *testing.T, handler http.Handler) *Fetcher {
	t.Helper()
	server := httptest.NewTLSServer(handler)
	t.Cleanup(server.Close)
	transport := server.Client().Transport.(*http.Transport).Clone()
	transport.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}
	config := transport.TLSClientConfig.Clone()
	if config == nil {
		config = &tls.Config{}
	}
	config.ServerName = fixtureHost
	transport.TLSClientConfig = config
	return newFetcher(transport)
}

type fakeKeys struct {
	mu      sync.Mutex
	secret  Secret
	err     error
	lookups int
}

func (k *fakeKeys) Lookup(_ context.Context, pluginID string, key Key) (Secret, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.lookups++
	if pluginID != "demo" {
		return Secret{}, ErrKeyMissing
	}
	return k.secret, k.err
}

func (k *fakeKeys) set(secret Secret, err error) {
	k.mu.Lock()
	k.secret, k.err = secret, err
	k.mu.Unlock()
}

func keyedRequest(url, keyID string) Request {
	return Request{
		PluginID: "demo", Version: "v1", WorkspaceID: "ws-1", URL: url, KeyID: keyID,
		Hosts: []string{fixtureHost, otherHost},
		Keys: []Key{
			{ID: "example", Host: fixtureHost, Header: "Authorization", Prefix: "Bearer "},
			{ID: "other", Host: otherHost, Header: "X-Api-Key"},
		},
	}
}

type hop struct {
	host, path, authorization, apiKey string
}

// PRD 33 and the slice's constraint: a key goes only to its own host, on the
// first hop and on every redirect, so a redirect to another declared host
// goes without it, and coming back carries it again.
func TestFetchAttachesTheKeyOnlyToItsOwnHostOnEveryHop(t *testing.T) {
	var mu sync.Mutex
	var hops []hop
	fetcher := keyedFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hops = append(hops, hop{host: r.Host, path: r.URL.Path, authorization: r.Header.Get("Authorization"), apiKey: r.Header.Get("X-Api-Key")})
		mu.Unlock()
		switch {
		case r.Host == fixtureHost && r.URL.Path == "/start":
			http.Redirect(w, r, "https://"+otherHost+"/middle", http.StatusFound)
		case r.Host == otherHost && r.URL.Path == "/middle":
			http.Redirect(w, r, "https://"+fixtureHost+"/end", http.StatusFound)
		default:
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("arrived"))
		}
	}))
	keys := &fakeKeys{secret: Secret{Value: fixtureSecret, Version: "v1"}}
	fetcher.SetKeySource(keys)

	response, err := fetcher.Fetch(context.Background(), keyedRequest("https://example.com/start", "example"))
	if err != nil || response.Body != "arrived" {
		t.Fatalf("response = %+v, %v", response, err)
	}
	want := []hop{
		{host: fixtureHost, path: "/start", authorization: "Bearer " + fixtureSecret},
		{host: otherHost, path: "/middle"},
		{host: fixtureHost, path: "/end", authorization: "Bearer " + fixtureSecret},
	}
	if fmt.Sprint(hops) != fmt.Sprint(want) {
		t.Fatalf("hops = %+v\nwant %+v", hops, want)
	}
	if strings.Contains(fmt.Sprint(response), fixtureSecret) {
		t.Fatal("the response carries the key")
	}

	// A key for the other host is not sent to this one at all.
	hops = nil
	if _, err := fetcher.Fetch(context.Background(), keyedRequest("https://example.com/plain", "other")); err != nil {
		t.Fatal(err)
	}
	if len(hops) != 1 || hops[0].apiKey != "" || hops[0].authorization != "" {
		t.Fatalf("hops = %+v", hops)
	}
	// Without a key named, nothing is attached, even on the key's host.
	hops = nil
	if _, err := fetcher.Fetch(context.Background(), keyedRequest("https://example.com/plain", "")); err != nil {
		t.Fatal(err)
	}
	if len(hops) != 1 || hops[0].authorization != "" {
		t.Fatalf("hops = %+v", hops)
	}
}

// A refusal reached after a keyed hop carries only its fixed message.
func TestFetchRefusalsNeverCarryTheKey(t *testing.T) {
	fetcher := keyedFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/away":
			http.Redirect(w, r, "https://undeclared.example.net/?k="+r.Header.Get("Authorization"), http.StatusFound)
		case "/image":
			w.Header().Set("Content-Type", "image/png")
		}
	}))
	fetcher.SetKeySource(&fakeKeys{secret: Secret{Value: fixtureSecret, Version: "v1"}})
	for path, want := range map[string]string{"/away": CodeRedirectNotAllowed, "/image": CodeUnsupportedContent} {
		_, err := fetcher.Fetch(context.Background(), keyedRequest("https://example.com"+path, "example"))
		if refusalCode(t, err) != want || strings.Contains(err.Error(), fixtureSecret) {
			t.Fatalf("%s: %v", path, err)
		}
	}
}

// PRD 34 and open question 4: an undeclared key, a key the user has not
// given, and a locked vault each have their own code, and no request is made.
func TestFetchRefusesAMissingUndeclaredOrLockedKeyBeforeAnyRequest(t *testing.T) {
	var hits atomic.Int32
	fetcher := keyedFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { hits.Add(1) }))
	if _, err := fetcher.Fetch(context.Background(), keyedRequest("https://example.com/", "example")); refusalCode(t, err) != CodeKeyMissing {
		t.Fatalf("no key source: %v", err)
	}
	keys := &fakeKeys{}
	fetcher.SetKeySource(keys)
	cases := []struct {
		keyID string
		err   error
		want  string
	}{
		{"nope", nil, CodeKeyNotDeclared},
		{"Example", nil, CodeKeyNotDeclared},
		{"example", ErrKeyMissing, CodeKeyMissing},
		{"example", ErrVaultLocked, CodeVaultLocked},
		{"example", errors.New("vault: malformed record"), CodeKeyMissing},
	}
	for _, c := range cases {
		keys.set(Secret{}, c.err)
		_, err := fetcher.Fetch(context.Background(), keyedRequest("https://example.com/", c.keyID))
		if code := refusalCode(t, err); code != c.want {
			t.Fatalf("%s/%v: code = %s, want %s", c.keyID, c.err, code, c.want)
		}
		if strings.Contains(err.Error(), "malformed") {
			t.Fatalf("the vault's detail reached the page: %v", err)
		}
	}
	// An empty key is never sent as a header with nothing after the prefix.
	keys.set(Secret{Version: "v1"}, nil)
	if _, err := fetcher.Fetch(context.Background(), keyedRequest("https://example.com/", "example")); refusalCode(t, err) != CodeKeyMissing {
		t.Fatalf("empty key: %v", err)
	}
	if hits.Load() != 0 {
		t.Fatalf("a refused request reached the server %d times", hits.Load())
	}
}

// The slice's constraint: a reused answer never outlives its key. Keyed
// answers are kept apart from unkeyed ones, a replaced key retires them, and
// a removed key or locked vault is reported even when one could be reused.
func TestFetchKeepsKeyedAnswersApartAndNeverReusesPastTheKey(t *testing.T) {
	var hits atomic.Int32
	fetcher := keyedFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count := hits.Add(1)
		w.Header().Set("Content-Type", "text/plain")
		_, _ = fmt.Fprintf(w, "answer %d keyed=%v", count, r.Header.Get("Authorization") != "")
	}))
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	fetcher.now = func() time.Time { return now }
	keys := &fakeKeys{secret: Secret{Value: fixtureSecret, Version: "v1"}}
	fetcher.SetKeySource(keys)
	fetch := func(keyID string) (Response, error) {
		req := keyedRequest("https://example.com/data", keyID)
		req.ReuseSeconds = 300
		return fetcher.Fetch(context.Background(), req)
	}
	mustBody := func(keyID, want string, reused bool) {
		t.Helper()
		response, err := fetch(keyID)
		if err != nil || response.Body != want || response.Reused != reused {
			t.Fatalf("key %q: %+v %v, want %q reused=%v", keyID, response, err, want, reused)
		}
	}
	mustBody("example", "answer 1 keyed=true", false)
	mustBody("example", "answer 1 keyed=true", true)
	// An unkeyed request for the same address never gets the keyed answer.
	mustBody("", "answer 2 keyed=false", false)
	mustBody("", "answer 2 keyed=false", true)
	// A replaced key retires every answer fetched with the old one.
	keys.set(Secret{Value: "replacement", Version: "v2"}, nil)
	mustBody("example", "answer 3 keyed=true", false)
	// A locked vault or a removed key is reported although an answer exists.
	keys.set(Secret{}, ErrVaultLocked)
	if _, err := fetch("example"); refusalCode(t, err) != CodeVaultLocked {
		t.Fatalf("locked: %v", err)
	}
	keys.set(Secret{}, ErrKeyMissing)
	if _, err := fetch("example"); refusalCode(t, err) != CodeKeyMissing {
		t.Fatalf("removed: %v", err)
	}
	// DropKey forgets the keyed answers and keeps the unkeyed one.
	keys.set(Secret{Value: "replacement", Version: "v2"}, nil)
	fetcher.DropKey("demo", "example")
	mustBody("example", "answer 4 keyed=true", false)
	mustBody("", "answer 2 keyed=false", true)
	fetcher.DropKey("demo", "")
	mustBody("example", "answer 5 keyed=true", false)
	for cacheKey, entry := range fetcher.cache {
		if strings.Contains(cacheKey, fixtureSecret) || strings.Contains(cacheKey, "replacement") || strings.Contains(entry.response.Body, "replacement") {
			t.Fatalf("the cache holds a key: %q", cacheKey)
		}
	}
}

func TestKeyDeclarationRules(t *testing.T) {
	for _, id := range []string{"example", "a", "api_key-2", strings.Repeat("a", MaxKeyIDBytes)} {
		if !ValidKeyID(id) {
			t.Fatalf("id %q refused", id)
		}
	}
	for _, id := range []string{"", "Example", "2key", "-key", "key.name", "key name", strings.Repeat("a", MaxKeyIDBytes+1)} {
		if ValidKeyID(id) {
			t.Fatalf("id %q accepted", id)
		}
	}
	for _, header := range []string{"Authorization", "X-Api-Key", "api-key", "X-RapidAPI-Key", "Ocp-Apim-Subscription-Key"} {
		if !ValidKeyHeader(header) {
			t.Fatalf("header %q refused", header)
		}
	}
	for _, header := range []string{
		"", "Host", "host", "Cookie", "Connection", "Keep-Alive", "Transfer-Encoding", "TE", "Trailer",
		"Upgrade", "Content-Length", "Expect", "Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "Via",
		"Max-Forwards", "Range", "If-None-Match", "Accept-Encoding", "User-Agent", "Accept", "Referer",
		"Origin", "Proxy-Authorization", "Proxy-Connection", "Sec-Fetch-Site", "Bad Header", "X-Key:",
		"X\r\nInjected", "Kéy", strings.Repeat("X", MaxKeyHeaderBytes+1),
	} {
		if ValidKeyHeader(header) {
			t.Fatalf("header %q accepted", header)
		}
	}
	for _, prefix := range []string{"", "Bearer ", "Token ", "ApiKey="} {
		if !ValidKeyPrefix(prefix) {
			t.Fatalf("prefix %q refused", prefix)
		}
	}
	for _, prefix := range []string{"Bearer\r\n", "\t", "Bé", strings.Repeat("a", MaxKeyPrefixBytes+1)} {
		if ValidKeyPrefix(prefix) {
			t.Fatalf("prefix %q accepted", prefix)
		}
	}
	for raw, want := range map[string]string{
		"abc123":             "abc123",
		"  abc123\n":         "abc123",
		"\r\nkey with space": "key with space",
	} {
		if got, ok := NormalizeKeyText(raw); !ok || got != want {
			t.Fatalf("%q = %q, %v", raw, got, ok)
		}
	}
	for _, raw := range []string{"", "   ", "ab\ncd", "ab\rcd", "ab\tcd", "ab\x00cd", "clé", strings.Repeat("a", MaxKeyTextBytes+1)} {
		if _, ok := NormalizeKeyText(raw); ok {
			t.Fatalf("%q accepted", raw)
		}
	}
}
