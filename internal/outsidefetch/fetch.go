// Package outsidefetch makes the outside requests a plugin dashboard asks Ori
// for (plugin dashboards PRD, Slice B). A dashboard's frame cannot reach the
// network itself (its policy keeps connect-src 'none'); it asks Ori through
// the bridge, and Ori fetches only from the exact hosts the plugin declared and
// the user approved.
//
// Every request is a plain GET over HTTPS on the standard port, with no body,
// no cookies and nothing that identifies the user, the workspace or the
// computer. Addresses are checked by the one shared outbound policy
// (urlsafety.NewPublicTransport), which refuses private, loopback and
// link-local answers and dials only the address it checked. Nothing here runs
// on a timer or retries: a request happens only when an open page asks.
package outsidefetch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/urlsafety"
	"github.com/johnjallday/ori-agent/internal/workspacesurface"
)

// The limits a dashboard's outside requests run under (PRD 18, 22, 24, 25).
const (
	MaxHosts          = 8
	MaxReasonRunes    = 80
	MaxURLBytes       = 2000
	MaxResponseBytes  = 1 << 20
	MaxRedirects      = 3
	Timeout           = 10 * time.Second
	RequestsPerMinute = 60
	MaxReuseSeconds   = 3600
)

// The fixed codes a refused or failed request reaches the page as (PRD 27).
// The key codes are in keys.go. approval_required is never returned: every
// changed release is approved before it runs, so a page never asks with a key
// that is waiting for approval. tab_not_open is the surface host's own refusal
// for a page that asks while its tab is hidden (PRD 26); it never reaches here.
const (
	CodeHostNotDeclared    = "host_not_declared"
	CodeBlockedAddress     = "blocked_address"
	CodeRedirectNotAllowed = "redirect_not_allowed"
	CodeTooLarge           = "too_large"
	CodeTimedOut           = "timed_out"
	CodeRateLimited        = "rate_limited"
	CodeUnsupportedContent = "unsupported_content"
	CodeNetworkError       = "network_error"
	CodeTabNotOpen         = "tab_not_open"
)

// Ori sends this and nothing else that could tell one user from another.
const (
	userAgent    = "Ori"
	acceptHeader = "application/json, text/*;q=0.9"
)

// The reuse cache is bounded in entries and bytes across every plugin and
// workspace, so a page cannot grow Ori's memory by asking for many URLs.
const (
	maxCacheEntries = 256
	maxCacheBytes   = 32 << 20
)

// Request is one fetch, with the plugin's identity and declared hosts taken
// from Ori's trusted registration, never from the page.
type Request struct {
	PluginID string
	// Version is the installed release's component fingerprint, so a new
	// release never reuses a response fetched for an older one.
	Version     string
	WorkspaceID string
	// Hosts are the exact host names the plugin declared and the user
	// approved.
	Hosts        []string
	URL          string
	ReuseSeconds int
	// Keys are the keys the plugin declared, from the same registration.
	Keys []Key
	// KeyID is the declared key the page named, or "" for none. The page
	// names a key and chooses nothing else: its host, header and prefix come
	// from Keys.
	KeyID string
}

// Response is what the page receives.
type Response struct {
	Status      int    `json:"status"`
	ContentType string `json:"content_type"`
	Body        string `json:"body"`
	// Reused says the response came from an earlier request for the same URL
	// within the page's reuse window, so no outside request was made.
	Reused bool `json:"reused"`
}

// Fetcher holds the transport, the per-plugin-per-workspace rate windows and
// the reuse cache. One Fetcher serves every dashboard in the process.
type Fetcher struct {
	transport http.RoundTripper
	timeout   time.Duration
	now       func() time.Time

	// keysMu guards the two hooks installed after construction.
	keysMu   sync.RWMutex
	keys     KeySource
	recorder Recorder

	mu         sync.Mutex
	windows    map[string][]time.Time
	cache      map[string]cacheEntry
	cacheBytes int
}

type cacheEntry struct {
	response  Response
	fetchedAt time.Time
	size      int
	// keyTag is plugin and key id for an answer fetched with a key, so
	// DropKey can find it; "" for an answer fetched without one.
	keyTag string
}

// SetKeySource installs the source of users' keys. Without one, a request
// that names a key answers key_missing.
func (f *Fetcher) SetKeySource(source KeySource) {
	if f == nil {
		return
	}
	f.keysMu.Lock()
	f.keys = source
	f.keysMu.Unlock()
}

func (f *Fetcher) keySource() KeySource {
	f.keysMu.RLock()
	defer f.keysMu.RUnlock()
	return f.keys
}

// DropKey forgets every reused answer fetched with one plugin's key, or with
// any of its keys when keyID is "". Ori calls it when a key is replaced or
// removed and when the plugin is uninstalled.
func (f *Fetcher) DropKey(pluginID, keyID string) {
	if f == nil {
		return
	}
	prefix := pluginID + "\x00"
	f.mu.Lock()
	defer f.mu.Unlock()
	for cacheKey, entry := range f.cache {
		if entry.keyTag == "" {
			continue
		}
		if (keyID == "" && strings.HasPrefix(entry.keyTag, prefix)) || entry.keyTag == prefix+keyID {
			f.dropLocked(cacheKey)
		}
	}
}

// New returns the production fetcher on the shared public-address transport.
func New() *Fetcher {
	return newFetcher(urlsafety.NewPublicTransport())
}

func newFetcher(transport http.RoundTripper) *Fetcher {
	return &Fetcher{
		transport: transport, timeout: Timeout, now: time.Now,
		windows: map[string][]time.Time{}, cache: map[string]cacheEntry{},
	}
}

func refusal(code, message string) error {
	return &workspacesurface.OperationRefusal{Code: code, Message: message}
}

// errRedirect marks a redirect CheckRedirect refused, so it is reported as
// redirect_not_allowed rather than as a network failure.
var errRedirect = errors.New("outside redirect refused")

// Fetch makes one request, or answers from the reuse cache, or refuses with an
// OperationRefusal carrying one of the fixed codes. Every request that is
// made or refused here is written to the request record; a reused answer is
// not, because nothing was asked of the outside service.
func (f *Fetcher) Fetch(ctx context.Context, request Request) (response Response, err error) {
	if f == nil || f.transport == nil {
		return Response{}, refusal(CodeNetworkError, "Ori cannot make outside requests right now.")
	}
	var checked *url.URL
	attached, reused := false, false
	defer func() {
		if !reused {
			f.record(request, checked, response, err, attached)
		}
	}()
	target, err := checkURL(request.URL, request.Hosts)
	if err != nil {
		return Response{}, refusal(CodeHostNotDeclared, "Only https:// addresses on this page's declared hosts can be fetched.")
	}
	checked = target
	// The key is resolved before anything is reused, so a removed key or a
	// locked vault is reported even when an earlier answer could be reused:
	// a reused answer never outlives its key.
	key, secret, err := f.resolveKey(ctx, request)
	if err != nil {
		return Response{}, err
	}
	reuse := request.ReuseSeconds
	if reuse < 0 || reuse > MaxReuseSeconds {
		reuse = 0
	}
	// An answer fetched with a key is kept apart from one fetched without,
	// and under the stored key's version, so replacing the key retires it.
	keyPart, keyTag := "", ""
	if key != nil {
		keyPart = "key\x00" + key.ID + "\x00" + secret.Version
		keyTag = request.PluginID + "\x00" + key.ID
	}
	cacheKey := strings.Join([]string{request.PluginID, request.Version, request.WorkspaceID, keyPart, target.String()}, "\x00")
	if reuse > 0 {
		if cached, ok := f.cached(cacheKey, time.Duration(reuse)*time.Second); ok {
			cached.Reused = true
			reused = true
			return cached, nil
		}
	}
	if !f.admit(request.PluginID + "\x00" + request.WorkspaceID) {
		return Response{}, refusal(CodeRateLimited, fmt.Sprintf("This page asked for more than %d outside requests in a minute.", RequestsPerMinute))
	}
	response, attached, err = f.do(ctx, target, request.Hosts, key, secret.Value)
	if err != nil {
		return Response{}, err
	}
	if reuse > 0 && response.Status >= 200 && response.Status < 300 {
		f.store(cacheKey, keyTag, response)
	}
	return response, nil
}

// SetRecorder installs the request record. Without one nothing is recorded.
func (f *Fetcher) SetRecorder(recorder Recorder) {
	if f == nil {
		return
	}
	f.keysMu.Lock()
	f.recorder = recorder
	f.keysMu.Unlock()
}

// record writes one entry: where the page asked, and what came of it. It
// holds no key (the page only named one), no query string, no body and no
// headers.
func (f *Fetcher) record(request Request, checked *url.URL, response Response, err error, attached bool) {
	f.keysMu.RLock()
	recorder := f.recorder
	f.keysMu.RUnlock()
	if recorder == nil {
		return
	}
	host, path := recordTarget(request.URL, checked)
	entry := RecordEntry{
		At: f.now(), PluginID: request.PluginID, WorkspaceID: request.WorkspaceID,
		Host: host, Path: path, KeyAttached: attached,
	}
	if err != nil {
		entry.Code = CodeNetworkError
		var refused *workspacesurface.OperationRefusal
		if errors.As(err, &refused) {
			if code, _, ok := refused.Public(); ok {
				entry.Code = code
			}
		}
	} else {
		entry.Status, entry.Size = response.Status, len(response.Body)
	}
	recorder.Record(entry)
}

// resolveKey finds the declared key the page named and the user's key for it.
// It returns a nil key when the page named none.
func (f *Fetcher) resolveKey(ctx context.Context, request Request) (*Key, Secret, error) {
	if request.KeyID == "" {
		return nil, Secret{}, nil
	}
	var key *Key
	for index := range request.Keys {
		if request.Keys[index].ID == request.KeyID {
			key = &request.Keys[index]
			break
		}
	}
	if key == nil {
		return nil, Secret{}, refusal(CodeKeyNotDeclared, "This page did not declare that key, so Ori does not send it.")
	}
	source := f.keySource()
	if source == nil {
		return nil, Secret{}, refusal(CodeKeyMissing, "Ori cannot read keys right now.")
	}
	secret, err := source.Lookup(ctx, request.PluginID, *key)
	switch {
	case errors.Is(err, ErrVaultLocked):
		return nil, Secret{}, refusal(CodeVaultLocked, "The vault that holds this page's key is locked. Unlock it in Ori.")
	case err != nil || secret.Value == "":
		// Any other failure to read the key is reported as missing: the user
		// can add it again on Ori's screen, and no detail reaches the page.
		return nil, Secret{}, refusal(CodeKeyMissing, "This page needs a key you have not given Ori yet. Add it in Ori.")
	}
	return key, secret, nil
}

// do makes the request. It reports whether a key was attached on any hop.
func (f *Fetcher) do(parent context.Context, target *url.URL, hosts []string, key *Key, secret string) (Response, bool, error) {
	ctx, cancel := context.WithTimeout(parent, f.timeout)
	defer cancel()
	attached := false
	client := &http.Client{
		Transport: f.transport,
		// No Jar: no cookie is ever stored or sent.
		CheckRedirect: func(next *http.Request, via []*http.Request) error {
			if len(via) > MaxRedirects {
				return errRedirect
			}
			if _, err := checkURL(next.URL.String(), hosts); err != nil {
				return errRedirect
			}
			// Nothing from the previous hop survives, including a Referer
			// and the key: it is set again only for its own host.
			clear(next.Header)
			setHeaders(next)
			attached = attachKey(next, key, secret) || attached
			return nil
		},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return Response{}, false, refusal(CodeHostNotDeclared, "Only https:// addresses on this page's declared hosts can be fetched.")
	}
	setHeaders(req)
	attached = attachKey(req, key, secret)
	response, err := f.read(ctx, client, req)
	return response, attached, err
}

// attachKey sets the key's header when the request goes to the key's own
// host, and reports whether it did. On any other host the request goes
// without it.
func attachKey(req *http.Request, key *Key, secret string) bool {
	if key == nil || secret == "" || strings.ToLower(req.URL.Hostname()) != key.Host {
		return false
	}
	req.Header.Set(key.Header, key.Prefix+secret)
	return true
}

func (f *Fetcher) read(ctx context.Context, client *http.Client, req *http.Request) (Response, error) {
	resp, err := client.Do(req)
	if err != nil {
		return Response{}, classify(ctx, err)
	}
	defer func() { _ = resp.Body.Close() }()
	mediaType, ok := allowedContent(resp.Header.Get("Content-Type"))
	if !ok {
		return Response{}, refusal(CodeUnsupportedContent, "Ori passes on text and JSON responses only.")
	}
	if resp.ContentLength > MaxResponseBytes {
		return Response{}, refusal(CodeTooLarge, "The response is larger than 1 MB.")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, MaxResponseBytes+1))
	if err != nil {
		return Response{}, classify(ctx, err)
	}
	if len(body) > MaxResponseBytes {
		return Response{}, refusal(CodeTooLarge, "The response is larger than 1 MB.")
	}
	if !utf8.Valid(body) {
		return Response{}, refusal(CodeUnsupportedContent, "Ori passes on UTF-8 text and JSON responses only.")
	}
	return Response{Status: resp.StatusCode, ContentType: mediaType, Body: string(body)}, nil
}

func setHeaders(req *http.Request) {
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", acceptHeader)
}

// classify turns a transport failure into one fixed code. Details of the
// failure (addresses, server messages) never reach the page.
func classify(ctx context.Context, err error) error {
	switch {
	case errors.Is(err, errRedirect):
		return refusal(CodeRedirectNotAllowed, fmt.Sprintf("The host redirected somewhere this page did not declare, or more than %d times.", MaxRedirects))
	case errors.Is(err, urlsafety.ErrBlockedAddress):
		return refusal(CodeBlockedAddress, "That host points to a private or local address, so Ori does not contact it.")
	case errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) || isTimeout(err):
		return refusal(CodeTimedOut, "The host did not answer within 10 seconds.")
	default:
		return refusal(CodeNetworkError, "Ori could not reach that host.")
	}
}

func isTimeout(err error) bool {
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

// allowedContent accepts text and JSON (PRD 24) and returns the bare media
// type the page sees.
func allowedContent(header string) (string, bool) {
	mediaType, _, err := mime.ParseMediaType(header)
	if err != nil {
		return "", false
	}
	mediaType = strings.ToLower(mediaType)
	switch {
	case strings.HasPrefix(mediaType, "text/"),
		mediaType == "application/json",
		strings.HasPrefix(mediaType, "application/") && strings.HasSuffix(mediaType, "+json"):
		return mediaType, true
	}
	return "", false
}

// checkURL accepts an absolute https:// URL on the standard port whose host is
// exactly one of hosts (PRD 20), and returns it without its fragment.
func checkURL(raw string, hosts []string) (*url.URL, error) {
	if raw == "" || len(raw) > MaxURLBytes || !utf8.ValidString(raw) {
		return nil, errors.New("url is empty, too long or not UTF-8")
	}
	for _, ch := range raw {
		if unicode.IsControl(ch) || unicode.IsSpace(ch) || unicode.Is(unicode.Cf, ch) {
			return nil, errors.New("url contains a control or space character")
		}
	}
	target, err := url.Parse(raw)
	if err != nil || !target.IsAbs() || target.Scheme != "https" || target.Opaque != "" || target.User != nil {
		return nil, errors.New("url is not an absolute https URL")
	}
	if port := target.Port(); (port != "" && port != "443") || strings.HasSuffix(target.Host, ":") {
		return nil, errors.New("url is not on the standard port")
	}
	// Host names are case-insensitive; declared hosts are stored lowercase.
	host := strings.ToLower(target.Hostname())
	declared := false
	for _, candidate := range hosts {
		declared = declared || (candidate != "" && host == candidate)
	}
	if !declared {
		return nil, errors.New("host is not declared")
	}
	target.Fragment, target.RawFragment = "", ""
	return target, nil
}

// admit applies the rate limit for one plugin on one workspace: a sliding
// one-minute window of actual outside requests. A reused response does not
// count, because nothing was sent.
func (f *Fetcher) admit(key string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := f.now()
	cutoff := now.Add(-time.Minute)
	if len(f.windows) > 256 {
		for other, times := range f.windows {
			if len(times) == 0 || !times[len(times)-1].After(cutoff) {
				delete(f.windows, other)
			}
		}
	}
	times := f.windows[key]
	kept := times[:0]
	for _, at := range times {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= RequestsPerMinute {
		f.windows[key] = kept
		return false
	}
	f.windows[key] = append(kept, now)
	return true
}

func (f *Fetcher) cached(key string, maxAge time.Duration) (Response, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	entry, ok := f.cache[key]
	if !ok {
		return Response{}, false
	}
	age := f.now().Sub(entry.fetchedAt)
	if age > time.Duration(MaxReuseSeconds)*time.Second {
		f.dropLocked(key)
		return Response{}, false
	}
	if age > maxAge {
		return Response{}, false
	}
	return entry.response, true
}

func (f *Fetcher) store(key, keyTag string, response Response) {
	size := len(key) + len(response.Body) + len(response.ContentType)
	if size > maxCacheBytes {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.dropLocked(key)
	now := f.now()
	for other, entry := range f.cache {
		if now.Sub(entry.fetchedAt) > time.Duration(MaxReuseSeconds)*time.Second {
			f.dropLocked(other)
		}
	}
	for len(f.cache) >= maxCacheEntries || f.cacheBytes+size > maxCacheBytes {
		oldest, found := "", false
		var oldestAt time.Time
		for other, entry := range f.cache {
			if !found || entry.fetchedAt.Before(oldestAt) {
				oldest, oldestAt, found = other, entry.fetchedAt, true
			}
		}
		if !found {
			break
		}
		f.dropLocked(oldest)
	}
	f.cache[key] = cacheEntry{response: response, fetchedAt: now, size: size, keyTag: keyTag}
	f.cacheBytes += size
}

func (f *Fetcher) dropLocked(key string) {
	if entry, ok := f.cache[key]; ok {
		f.cacheBytes -= entry.size
		delete(f.cache, key)
	}
}

// Encode writes a response as the operation's output. HTML characters are not
// escaped, so a page's markup is not tripled in size on the way through.
func Encode(response Response) (json.RawMessage, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(response); err != nil {
		return nil, err
	}
	return json.RawMessage(bytes.TrimRight(buffer.Bytes(), "\n")), nil
}
