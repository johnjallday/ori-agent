package workspace

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"

	"github.com/johnjallday/ori-agent/internal/filewatcher"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
)

// Downloads for Ori is a Chrome extension (extensions/downloads) that tells
// Ori which download Chrome just finished. It is paired from the Mailroom with
// a one-time code, and every exchange is one short loopback socket on which
// both sides prove they hold the pairing key. Chrome sends a file's location
// only after Ori's authenticated yes in that same exchange.
//
// Ori says yes only while the person chose "When the browser finishes" and its
// trigger listens for this very pairing and Downloads (download_help.go); in
// every other mode it says no before Chrome names a file, and the last report
// stays as it was. An accepted report can bring up the usual notice and
// nothing more: it grants no read, starts no model, opens, moves or sends no
// file and makes no ticket. Nothing is queued: a report Ori refuses, or never
// hears, is gone.

const (
	// DownloadsChromePath is the extension's one socket.
	DownloadsChromePath = "/api/downloads/chrome"
	// DownloadsChromeOrigin is the extension's fixed ID (the manifest key).
	DownloadsChromeOrigin = orihttp.DownloadsExtensionOrigin

	chromePairProtocol   = "ori-downloads-v1-pair"
	chromeReportProtocol = "ori-downloads-v1-report"
	chromeRevokeProtocol = "ori-downloads-v1-revoke"

	// chromeCodeLifetime is how long a pairing code can be used, once.
	chromeCodeLifetime = 5 * time.Minute
	// chromeExchange bounds one whole socket, from upgrade to close. Chrome
	// waits longer (LIMIT in extensions/downloads/bridge.js), so it never gives
	// up on a pairing Ori is still keeping.
	chromeExchange = 10 * time.Second
	// chromeLocationLimit bounds a reported location: a proof, a colon and an
	// absolute path no longer than macOS allows.
	chromeLocationLimit  = 64 + 1 + 1024
	chromeHandshakeLimit = 140
)

// Why the last pairing code did not pair.
const (
	chromeCodeExpired     = "expired"     // nobody used it in time
	chromeCodeInterrupted = "interrupted" // Chrome began and did not finish
)

// chromePairing is kept in Ori's private move document beside the help choice
// (download_help_store.go), never in a workspace folder.
type chromePairing struct {
	Key string `json:"key"`
	// RootID is the physical identity of the Downloads it was paired with. A
	// folder put in its place is not that Downloads.
	RootID   string    `json:"root_id"`
	PairedAt time.Time `json:"paired_at"`
}

// chromeConnection is what Ori holds in memory about Chrome. It is guarded by
// the help service's mu and never held while a socket waits.
type chromeConnection struct {
	invite  chromeInvite
	failure string
	// epoch ends when Chrome is disconnected, which closes every exchange
	// begun under it, mid-way or not.
	epoch context.Context
	end   context.CancelFunc
	last  *chromeReport
}

// chromeInvite is one pairing code. The first connection that proves it holds
// the code claims it; a claimed code never works again, whatever happens next.
type chromeInvite struct {
	code    string
	rootID  string
	until   time.Time
	claimed bool
	// choose is what Quick setup's button says beside the code it asks for:
	// pairing with this one also chooses "When the browser finishes". It is
	// kept only here, so whatever ends the code ends the wish with it.
	choose bool
}

// chromeReport is the last download Ori accepted from Chrome: a name, never a
// path, and never more than one. It lives as long as the process.
type chromeReport struct {
	name string
	at   time.Time
}

// DownloadsChromeRequest is the only request from Downloads for Ori that Ori's
// request guard lets through: the upgrade to its one socket, on this Mac, from
// the extension's exact origin. It admits no other route, and no other origin.
func DownloadsChromeRequest(r *http.Request) bool {
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	host, _, hostErr := net.SplitHostPort(r.Host)
	return err == nil && hostErr == nil && net.ParseIP(peer).IsLoopback() && host == "127.0.0.1" &&
		r.Method == http.MethodGet && r.URL.RequestURI() == DownloadsChromePath && len(r.Header.Values("Origin")) == 1 &&
		r.Header.Get("Origin") == DownloadsChromeOrigin && websocket.IsWebSocketUpgrade(r)
}

func chromeSecret() string {
	var buf [32]byte
	_, _ = rand.Read(buf[:])
	return hex.EncodeToString(buf[:])
}

func chromeMAC(key, message string) string {
	m := hmac.New(sha256.New, []byte(key))
	_, _ = m.Write([]byte(message))
	return hex.EncodeToString(m.Sum(nil))
}

func chromeNonce(value string) bool {
	if len(value) != 64 {
		return false
	}
	for _, c := range value {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// chromeEpoch is the current epoch. Callers hold mu.
func (s *downloadHelpService) chromeEpoch() context.Context {
	if s.chrome.epoch == nil {
		s.chrome.epoch, s.chrome.end = context.WithCancel(context.Background())
	}
	return s.chrome.epoch
}

// endChromeEpoch closes every exchange begun so far. Callers hold mu.
func (s *downloadHelpService) endChromeEpoch() {
	if s.chrome.end != nil {
		s.chrome.end()
	}
	s.chrome.epoch, s.chrome.end = context.WithCancel(context.Background())
}

// expireChromeCode ends a code nobody used in time. Callers hold mu.
func (s *downloadHelpService) expireChromeCode() {
	i := s.chrome.invite
	if i.code != "" && !i.claimed && !s.now().Before(i.until) {
		s.chrome.invite = chromeInvite{}
		s.chrome.failure = chromeCodeExpired
	}
}

// pairedReachable says the Downloads Chrome is paired with has a live link, as
// Ori knows its links now: still linked, still allowed and still that very
// folder. It reads no workspace again. Callers hold mu.
func (s *downloadHelpService) pairedReachable(rootID string) bool {
	if !s.running || rootID == "" {
		return false
	}
	for _, link := range s.links {
		if s.h.liveDownloadLink(link.ref.WorkspaceID, link.ref) && downloadsRootID(link.ref.Path) == rootID {
			return true
		}
	}
	return false
}

// Why Chrome cannot bring up help now, as the Mailroom names it.
const (
	browserReady        = "ready"
	browserDisconnected = "disconnected" // Chrome is not paired
	browserUnreachable  = "unreachable"  // paired with a Downloads Ori cannot reach now
)

// browserPairing is the pairing browser help listens for: Chrome paired with
// the Downloads whose identity is rootID, while that folder is still linked,
// allowed and the same one. Otherwise it says why not. Callers hold mu.
func (s *downloadHelpService) browserPairing(rootID string) (*chromePairing, string) {
	pairing, err := s.h.linkedMoves.chromePairing()
	switch {
	case err != nil:
		return nil, browserUnreachable
	case pairing == nil:
		return nil, browserDisconnected
	case rootID == "" || pairing.RootID != rootID:
		return nil, browserUnreachable
	}
	if !s.pairedReachable(rootID) {
		return nil, browserUnreachable
	}
	return pairing, browserReady
}

// downloadsRootID is a folder's physical identity, as openLinkedRoot finds it.
func downloadsRootID(path string) string {
	root, id, err := openLinkedRoot(path)
	if err != nil {
		return ""
	}
	_ = root.Close()
	return id
}

// chromeGrant is what one exchange may do, pinned before its challenge.
type chromeGrant struct {
	key   string
	valid context.Context
}

// grantChrome picks the key an exchange must prove. A pairing exchange proves
// the live code; the others prove the saved pairing.
func (s *downloadHelpService) grantChrome(mode string) chromeGrant {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running {
		return chromeGrant{}
	}
	g := chromeGrant{valid: s.chromeEpoch()}
	if mode == chromePairProtocol {
		s.expireChromeCode()
		if i := s.chrome.invite; i.code != "" && !i.claimed {
			g.key = i.code
		}
		return g
	}
	if pairing, err := s.h.linkedMoves.chromePairing(); err == nil && pairing != nil {
		g.key = pairing.Key
	}
	return g
}

// claimChromeCode spends the code for this exchange: the first proven attempt
// claims it, and no other attempt, at once or later, can.
func (s *downloadHelpService) claimChromeCode(g chromeGrant) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.expireChromeCode()
	i := &s.chrome.invite
	if g.valid.Err() != nil || i.code == "" || i.code != g.key || i.claimed {
		return false
	}
	i.claimed = true
	return true
}

// chromePairingFailed ends a claimed code that did not pair, when it is still
// the code the Mailroom shows. A newer code, Cancel or Disconnect say nothing.
func (s *downloadHelpService) chromePairingFailed(g chromeGrant) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if i := s.chrome.invite; i.code != "" && i.code == g.key {
		s.chrome.invite = chromeInvite{}
		s.chrome.failure = chromeCodeInterrupted
	}
}

// commitChromePairing saves the key Chrome has already saved, and only for the
// Downloads the code was made for, while that folder is still linked here.
func (s *downloadHelpService) commitChromePairing(g chromeGrant, key string) bool {
	release, err := s.h.admissionGate.Enter()
	if err != nil {
		return false
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.chrome.invite
	if g.valid.Err() != nil || i.code == "" || i.code != g.key || !i.claimed || !s.now().Before(i.until) {
		return false
	}
	if !s.pairedReachable(i.rootID) {
		return false
	}
	if s.h.linkedMoves.setChromePairing(&chromePairing{Key: key, RootID: i.rootID, PairedAt: s.now().UTC()}) != nil {
		return false
	}
	s.chrome.invite, s.chrome.failure, s.chrome.last = chromeInvite{}, "", nil
	// Browser help listens for this pairing from now on, never the one before.
	s.refresh()
	// The choice is a second write, by the rules of any other choice. Chrome
	// has already saved its key, so a choice that cannot be saved leaves the
	// pairing as it is, and every answer names the choice that still stands.
	if i.choose && s.choose(HelpOnBrowser) != nil {
		logger.Warn("Chrome is paired, but its choice for new downloads was not saved")
	}
	return true
}

// currentChromeKey says key is still the pairing. Callers hold mu.
func (s *downloadHelpService) currentChromeKey(g chromeGrant) (*chromePairing, bool) {
	if g.valid.Err() != nil {
		return nil, false
	}
	pairing, err := s.h.linkedMoves.chromePairing()
	if err != nil || pairing == nil || !hmac.Equal([]byte(pairing.Key), []byte(g.key)) {
		return nil, false
	}
	return pairing, true
}

// browserHeard is the browser trigger one exchange was told yes for. When that
// trigger ends, so does the exchange.
type browserHeard struct {
	id   string
	live context.Context
}

// listening is the live browser trigger, while it listens for this exchange's
// own pairing. It checks the choice, the pairing, the links and the folder
// first, and any change among them ends the trigger. Callers hold mu.
func (s *downloadHelpService) listening(g chromeGrant) (*downloadTrigger, *chromePairing) {
	pairing, ok := s.currentChromeKey(g)
	if !ok {
		return nil, nil
	}
	s.verify()
	t := s.trigger
	if s.mode != HelpOnBrowser || t == nil || t.mode != HelpOnBrowser || !hmac.Equal([]byte(t.chrome), []byte(pairing.Key)) || pairing.RootID != t.rootID {
		return nil, nil
	}
	return t, pairing
}

// wantsChromeReport is Ori's answer to Chrome: yes only in browser mode, while
// its trigger listens for this exact pairing, and Downloads is linked, allowed
// and the same folder. Any other mode answers no before Chrome names a file.
func (s *downloadHelpService) wantsChromeReport(g chromeGrant) (browserHeard, bool) {
	release, err := s.h.admissionGate.EnterReadRequest()
	if err != nil {
		return browserHeard{}, false
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()
	t, _ := s.listening(g)
	if t == nil {
		return browserHeard{}, false
	}
	return browserHeard{id: t.id, live: t.heard}, true
}

// acceptChromeReport checks everything again, at the moment of accepting: the
// choice and the trigger that said yes, the pairing, the link's access, the
// folder's identity and the file itself, read by name through one handle to
// that folder without following a link. An accepted file waits a moment for
// others that finish with it, then joins the notice if it is new.
func (s *downloadHelpService) acceptChromeReport(g chromeGrant, heard browserHeard, location string) bool {
	release, err := s.h.admissionGate.EnterReadRequest()
	if err != nil {
		return false
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()
	t, pairing := s.listening(g)
	if t == nil || t.id != heard.id {
		return false
	}
	name, ok := reportedName(t.path, location)
	if !ok {
		return false
	}
	root, id, err := openLinkedRoot(t.path)
	if err != nil {
		return false
	}
	defer func() { _ = root.Close() }()
	if id != pairing.RootID {
		return false
	}
	file, ok := downloadEntry(root, name)
	if !ok {
		return false
	}
	s.chrome.last = &chromeReport{name: file.Name, at: s.now()}
	s.reported(t, file)
	return true
}

// reported takes in one file Chrome finished. A file offered before, left in
// Downloads or already waiting is never taken twice; one already decided in
// the Inbox, or that the Inbox would not ask about, is dropped when its turn
// comes. Callers hold mu.
func (s *downloadHelpService) reported(t *downloadTrigger, file DirectoryEntry) {
	id := file.downloadID
	if _, waiting := t.tracker.pending[id]; waiting || t.tracker.known[id] || s.left[id] || s.offered[id] {
		return
	}
	t.tracker.pending[id] = arrivedFile{DirectoryEntry: file, since: s.now()}
	s.decide(t)
}

// rememberOffered keeps the files a browser trigger offered beyond its end,
// for as long as Ori runs: identities only, never a name or a path, and no
// more than the files left in Downloads are. Callers hold mu.
func (s *downloadHelpService) rememberOffered(t *downloadTrigger) {
	if s.offered == nil || len(s.offered) >= maxLeftDownloads {
		s.offered = map[string]bool{}
	}
	for _, file := range t.tracker.open {
		s.offered[file.downloadID] = true
	}
}

// reportedName is the name of a file directly inside folder, and only when
// location is exactly that: an absolute, clean path whose parent is the folder
// itself. A path that merely starts with the folder, or another folder's file
// of the same name, is not.
func reportedName(folder, location string) (string, bool) {
	if !utf8.ValidString(location) || strings.ContainsRune(location, 0) || !filepath.IsAbs(location) || filepath.Clean(location) != location {
		return "", false
	}
	dir, name := filepath.Split(location)
	if name == "" || filepath.Clean(dir) != filepath.Clean(folder) || filewatcher.IsPartialDownload(name) {
		return "", false
	}
	return name, true
}

// revokeChrome forgets the pairing this exchange proved, from Chrome's side.
func (s *downloadHelpService) revokeChrome(g chromeGrant) bool {
	release, err := s.h.admissionGate.Enter()
	if err != nil {
		return false
	}
	defer release()
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.currentChromeKey(g); !ok {
		return false
	}
	return s.forgetChrome() == nil
}

// forgetChrome forgets the pairing, the code and the last report, and closes
// every exchange that is open. Callers hold mu.
func (s *downloadHelpService) forgetChrome() error {
	if err := s.h.linkedMoves.setChromePairing(nil); err != nil {
		return err
	}
	s.chrome.invite, s.chrome.failure, s.chrome.last = chromeInvite{}, "", nil
	s.endChromeEpoch()
	if s.running {
		// Browser help pauses at once, with its notice and what was waiting.
		s.refresh()
	}
	return nil
}

// DownloadsChrome handles the extension's socket. One exchange per socket:
// a challenge from Ori, Chrome's proof, Ori's proof with its answer, then the
// one message that answer allows.
func (h *HTTPHandler) DownloadsChrome(w http.ResponseWriter, r *http.Request) {
	mode := r.Header.Get("Sec-WebSocket-Protocol")
	if !DownloadsChromeRequest(r) || !h.helpsWithDownloads() || (mode != chromePairProtocol && mode != chromeReportProtocol && mode != chromeRevokeProtocol) {
		http.Error(w, "Downloads for Ori is unavailable.", http.StatusForbidden)
		return
	}
	up := websocket.Upgrader{CheckOrigin: DownloadsChromeRequest, Subprotocols: []string{mode}}
	c, err := up.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer func() { _ = c.Close() }()
	h.downloadHelp.exchange(c, mode)
}

func (s *downloadHelpService) exchange(c *websocket.Conn, mode string) {
	c.SetReadLimit(chromeHandshakeLimit)
	deadline := time.Now().Add(chromeExchange)
	if c.SetReadDeadline(deadline) != nil || c.SetWriteDeadline(deadline) != nil {
		return
	}
	g := s.grantChrome(mode)
	if g.key == "" {
		return
	}
	// Disconnect closes this socket wherever the exchange is.
	stop := context.AfterFunc(g.valid, func() { _ = c.Close() })
	defer stop()
	nonce := chromeSecret()
	if c.WriteMessage(websocket.TextMessage, []byte(nonce)) != nil {
		return
	}
	kind, data, err := c.ReadMessage()
	client, proof, ok := strings.Cut(string(data), ":")
	transcript := mode + ":" + nonce + ":" + client
	if err != nil || kind != websocket.TextMessage || !ok || !chromeNonce(client) ||
		!hmac.Equal([]byte(proof), []byte(chromeMAC(g.key, "client:"+transcript))) {
		return
	}
	say := func(answer string) bool {
		return c.WriteMessage(websocket.TextMessage, []byte(answer+":"+chromeMAC(g.key, "server:"+transcript+":"+answer))) == nil
	}
	switch mode {
	case chromePairProtocol:
		if !s.claimChromeCode(g) {
			return
		}
		paired := false
		defer func() {
			if !paired {
				s.chromePairingFailed(g)
			}
		}()
		if !say("pair") {
			return
		}
		// Chrome saves the derived key first. Only then does Ori keep it, so a
		// working pairing is never replaced by one Chrome failed to save.
		kind, data, err = c.ReadMessage()
		if err != nil || kind != websocket.TextMessage || !hmac.Equal(data, []byte(chromeMAC(g.key, "stored:"+transcript))) {
			return
		}
		if paired = s.commitChromePairing(g, chromeMAC(g.key, "key:"+transcript)); paired {
			_ = c.WriteMessage(websocket.TextMessage, []byte(chromeMAC(g.key, "paired:"+transcript)))
		}
	case chromeReportProtocol:
		heard, wanted := s.wantsChromeReport(g)
		if !wanted {
			_ = say("skip")
			return
		}
		// A change of mode, pairing or folder closes this socket too.
		unheard := context.AfterFunc(heard.live, func() { _ = c.Close() })
		defer unheard()
		if !say("want") {
			return
		}
		c.SetReadLimit(chromeLocationLimit)
		kind, data, err = c.ReadMessage()
		if err != nil || kind != websocket.TextMessage || len(data) < 66 || data[64] != ':' {
			return
		}
		location := string(data[65:])
		if hmac.Equal(data[:64], []byte(chromeMAC(g.key, "location:"+transcript+":"+location))) {
			s.acceptChromeReport(g, heard, location)
		}
	case chromeRevokeProtocol:
		// Revoking ends the epoch, which would close this socket before Ori
		// confirms. A Disconnect that came first still wins: revokeChrome
		// checks the epoch under the lock.
		if stop() && s.revokeChrome(g) {
			_ = c.WriteMessage(websocket.TextMessage, []byte(chromeMAC(g.key, "revoked:"+transcript)))
		}
	}
}
