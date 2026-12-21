package workspace

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// chromeTalk is the extension's side of one exchange, spoken as Chrome does.
type chromeTalk struct {
	t          *testing.T
	c          *websocket.Conn
	key        string
	transcript string
}

func (f *helpFixture) chromeURL(t *testing.T) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(f.h.DownloadsChrome))
	t.Cleanup(server.Close)
	return "ws" + strings.TrimPrefix(server.URL, "http") + DownloadsChromePath
}

// dialChrome opens a socket and reads Ori's challenge. It returns nil when Ori
// closes before challenging, as it does for a key nobody holds.
func dialChrome(t *testing.T, url, protocol, key string) (*chromeTalk, string) {
	t.Helper()
	d := websocket.Dialer{Subprotocols: []string{protocol}}
	c, resp, err := d.Dial(url, http.Header{"Origin": {DownloadsChromeOrigin}})
	if resp != nil {
		_ = resp.Body.Close()
	}
	if err != nil {
		t.Fatalf("upgrade refused: %v", err)
	}
	t.Cleanup(func() { _ = c.Close() })
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, nonce, err := c.ReadMessage()
	if err != nil {
		return nil, ""
	}
	return &chromeTalk{t: t, c: c, key: key}, string(nonce)
}

// prove sends Chrome's proof for this challenge.
func (talk *chromeTalk) prove(protocol, nonce string) {
	client := chromeSecret()
	talk.transcript = protocol + ":" + nonce + ":" + client
	talk.send(client + ":" + chromeMAC(talk.key, "client:"+talk.transcript))
}

// answer reads Ori's answer and checks that Ori, too, holds the key. "" is a
// closed socket.
func (talk *chromeTalk) answer() string {
	talk.t.Helper()
	_, data, err := talk.c.ReadMessage()
	if err != nil {
		return ""
	}
	answer, proof, _ := strings.Cut(string(data), ":")
	if proof != chromeMAC(talk.key, "server:"+talk.transcript+":"+answer) {
		talk.t.Fatalf("unauthenticated answer %q", data)
	}
	return answer
}

func (talk *chromeTalk) send(message string) {
	_ = talk.c.WriteMessage(websocket.TextMessage, []byte(message))
}

// shut says Ori closed the socket within two seconds: not the client giving
// up at its own deadline, and well before Ori's own limit on an exchange.
func (talk *chromeTalk) shut() bool {
	_ = talk.c.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _, err := talk.c.ReadMessage()
	var timeout net.Error
	return err != nil && (!errors.As(err, &timeout) || !timeout.Timeout())
}

// closed waits for Ori to end the exchange, which it does after deciding.
func (talk *chromeTalk) closed() {
	for {
		if _, _, err := talk.c.ReadMessage(); err != nil {
			return
		}
	}
}

func openChrome(t *testing.T, url, protocol, key string) (*chromeTalk, string) {
	t.Helper()
	talk, nonce := dialChrome(t, url, protocol, key)
	if talk == nil {
		return nil, ""
	}
	talk.prove(protocol, nonce)
	return talk, talk.answer()
}

// pairWith is Chrome pairing with a code: saved, confirmed, then the key.
func pairWith(t *testing.T, url, code string) (string, bool) {
	t.Helper()
	talk, answer := openChrome(t, url, chromePairProtocol, code)
	if answer != "pair" {
		return "", false
	}
	talk.send(chromeMAC(code, "stored:"+talk.transcript))
	_, data, err := talk.c.ReadMessage()
	if err != nil || string(data) != chromeMAC(code, "paired:"+talk.transcript) {
		return "", false
	}
	return chromeMAC(code, "key:"+talk.transcript), true
}

// reportTo is one finished download: Ori's answer, and the location sent only
// after a yes.
func reportTo(t *testing.T, url, key, location string) string {
	t.Helper()
	talk, answer := openChrome(t, url, chromeReportProtocol, key)
	if answer == "want" {
		talk.send(chromeMAC(key, "location:"+talk.transcript+":"+location) + ":" + location)
		talk.closed()
	}
	return answer
}

func (f *helpFixture) browser(t *testing.T, handler http.HandlerFunc) chromeStatus {
	t.Helper()
	var body any
	if handler != nil {
		body = map[string]any{}
	} else {
		handler = f.h.GetDownloadsBrowser
	}
	out, _ := proposalCall(t, f.linkedOpenFixture, handler, "", body)
	if out.Code != http.StatusOK || out.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("browser status %d %s", out.Code, out.Body.String())
	}
	var status chromeStatus
	if err := json.Unmarshal(out.Body.Bytes(), &status); err != nil {
		t.Fatal(err)
	}
	return status
}

func (f *helpFixture) chromeCode(t *testing.T) string {
	t.Helper()
	status := f.browser(t, f.h.PairDownloadsBrowser)
	if !status.Pairing || len(status.Code) != 64 || status.ExpiresIn < 299 || status.ExpiresIn > 300 {
		t.Fatalf("no fresh code: %+v", status)
	}
	if again := f.browser(t, nil); again.Code != "" || !again.Pairing {
		t.Fatalf("the code is shown again: %+v", again)
	}
	return status.Code
}

func (f *helpFixture) pairChrome(t *testing.T, url string) string {
	t.Helper()
	key, ok := pairWith(t, url, f.chromeCode(t))
	if !ok {
		t.Fatal("a fresh code did not pair")
	}
	return key
}

// listenToChrome pairs Chrome and chooses "When the browser finishes", the one
// mode in which Ori wants its reports.
func (f *helpFixture) listenToChrome(t *testing.T, url string) string {
	t.Helper()
	key := f.pairChrome(t, url)
	f.choose(t, HelpOnBrowser)
	return key
}

func (f *helpFixture) lastReported(t *testing.T) string {
	t.Helper()
	if last := f.browser(t, nil).Last; last != nil {
		return last.Name
	}
	return ""
}

func TestDownloadsChromePairsOnceWithAFreshCode(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	if status := f.browser(t, nil); !status.Available || status.Connected || status.Pairing || status.Failure != "" {
		t.Fatalf("not disconnected at first: %+v", status)
	}
	if answer := reportTo(t, url, chromeSecret(), filepath.Join(f.root, "a.pdf")); answer != "" {
		t.Fatalf("an unpaired Chrome was answered %q", answer)
	}

	code := f.chromeCode(t)
	if _, ok := pairWith(t, url, chromeSecret()); ok {
		t.Fatal("a code Ori never made paired")
	}
	key, ok := pairWith(t, url, code)
	if !ok {
		t.Fatal("a fresh code did not pair")
	}
	status := f.browser(t, nil)
	if !status.Connected || !status.Reachable || status.Pairing || status.Last != nil || status.Failure != "" {
		t.Fatalf("not connected before the first report: %+v", status)
	}
	if _, ok := pairWith(t, url, code); ok {
		t.Fatal("a used code paired again")
	}
	saved, err := f.h.linkedMoves.chromePairing()
	if err != nil || saved == nil || saved.Key != key || saved.Key == code || saved.RootID != downloadsRootID(f.root) {
		t.Fatalf("saved pairing %+v, %v", saved, err)
	}
	data, _ := os.ReadFile(f.h.linkedMoves.path)
	if strings.Contains(string(data), code) {
		t.Fatal("the code itself was saved")
	}

	// Pairing alone chooses nothing: until the person chooses the browser, Ori
	// turns every report away before Chrome names a file.
	f.add(t, "Before restart.pdf")
	if answer := reportTo(t, url, key, filepath.Join(f.root, "Before restart.pdf")); answer != "skip" || f.lastReported(t) != "" || f.status(t).Mode != HelpOnArrival {
		t.Fatalf("pairing alone asked for a report: %q", answer)
	}
	f.choose(t, HelpOnBrowser)
	if !f.browser(t, nil).Wants {
		t.Fatal("the browser was chosen and Ori does not say it wants reports")
	}
	// Pairing and the choice survive a restart; what Chrome reported last does not.
	if reportTo(t, url, key, filepath.Join(f.root, "Before restart.pdf")); f.lastReported(t) != "Before restart.pdf" {
		t.Fatal("the paired key was not accepted")
	}
	f.restart(t)
	if status := f.browser(t, nil); !status.Connected || status.Last != nil || !status.Wants {
		t.Fatalf("after a restart: %+v", status)
	}
	if answer := reportTo(t, url, key, filepath.Join(f.root, "Before restart.pdf")); answer != "want" {
		t.Fatalf("the pairing did not survive a restart: %q", answer)
	}
}

func TestDownloadsChromeCodeWorksOnceEvenAtOnce(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	code := f.chromeCode(t)
	const attempts = 6
	talks := make([]*chromeTalk, attempts)
	nonces := make([]string, attempts)
	for i := range talks {
		talks[i], nonces[i] = dialChrome(t, url, chromePairProtocol, code)
		if talks[i] == nil {
			t.Fatal("a live code was not challenged")
		}
	}
	answers := make([]string, attempts)
	var wg sync.WaitGroup
	for i := range talks {
		wg.Go(func() {
			talks[i].prove(chromePairProtocol, nonces[i])
			answers[i] = talks[i].answer()
		})
	}
	wg.Wait()
	winner := -1
	for i, answer := range answers {
		if answer == "pair" {
			if winner >= 0 {
				t.Fatalf("one code claimed twice: %v", answers)
			}
			winner = i
		} else if answer != "" {
			t.Fatalf("answer %q", answer)
		}
	}
	if winner < 0 {
		t.Fatal("nobody claimed the code")
	}
	talk := talks[winner]
	talk.send(chromeMAC(code, "stored:"+talk.transcript))
	if _, data, err := talk.c.ReadMessage(); err != nil || string(data) != chromeMAC(code, "paired:"+talk.transcript) {
		t.Fatal("the one claim did not pair")
	}
	if !f.browser(t, nil).Connected {
		t.Fatal("not connected")
	}
}

func TestDownloadsChromeFailedPairingKeepsTheWorkingKey(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.add(t, "Report.pdf")

	// Chrome claims a new code and never confirms it saved the key.
	code := f.chromeCode(t)
	talk, answer := openChrome(t, url, chromePairProtocol, code)
	if answer != "pair" {
		t.Fatal("the new code was not claimed")
	}
	talk.send("aborted")
	talk.closed()
	status := f.browser(t, nil)
	if !status.Connected || status.Pairing || status.Failure != chromeCodeInterrupted {
		t.Fatalf("an interrupted pairing: %+v", status)
	}
	if _, ok := pairWith(t, url, code); ok {
		t.Fatal("an interrupted code worked again")
	}
	if reportTo(t, url, key, filepath.Join(f.root, "Report.pdf")); f.lastReported(t) != "Report.pdf" {
		t.Fatal("an interrupted pairing broke the working one")
	}

	// A code nobody uses in time.
	code = f.chromeCode(t)
	s := f.h.downloadHelp
	s.mu.Lock()
	s.chrome.invite.until = time.Now().Add(-time.Second)
	s.mu.Unlock()
	if _, ok := pairWith(t, url, code); ok {
		t.Fatal("an expired code paired")
	}
	if status := f.browser(t, nil); status.Failure != chromeCodeExpired || status.Pairing || !status.Connected {
		t.Fatalf("an expired code: %+v", status)
	}
	// Cancel ends a code without touching the pairing.
	code = f.chromeCode(t)
	if status := f.browser(t, f.h.CancelDownloadsBrowser); status.Pairing || status.Failure != "" || !status.Connected {
		t.Fatalf("after Cancel: %+v", status)
	}
	if _, ok := pairWith(t, url, code); ok {
		t.Fatal("a cancelled code paired")
	}
}

func TestDownloadsChromeReportsOnlyAFileTheInboxWouldList(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.add(t, "Invoice 1042.pdf")
	outside := t.TempDir()
	for _, name := range []string{"Invoice 1042.pdf", "Elsewhere.pdf"} {
		if err := os.WriteFile(filepath.Join(outside, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Mkdir(filepath.Join(f.root, "Folder"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.root, "Folder", "Inside.pdf"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "Elsewhere.pdf"), filepath.Join(f.root, "Link.pdf")); err != nil {
		t.Fatal(err)
	}
	f.add(t, "Big.zip.crdownload")
	if err := os.WriteFile(filepath.Join(f.root+"-copy.pdf"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(f.root + "-copy.pdf") })

	for _, location := range []string{
		filepath.Join(outside, "Invoice 1042.pdf"), // the same name, in another folder
		filepath.Join(outside, "Elsewhere.pdf"),
		filepath.Join(f.root, "Folder", "Inside.pdf"),        // not loose in Downloads
		filepath.Join(f.root, "Folder"),                      // a folder
		filepath.Join(f.root, "Link.pdf"),                    // a link out
		filepath.Join(f.root, "Missing.pdf"),                 // not there
		filepath.Join(f.root, "Big.zip.crdownload"),          // still downloading
		f.root + "-copy.pdf",                                 // only starts like Downloads
		f.root + "/Folder/../Invoice 1042.pdf",               // not a clean path
		"Invoice 1042.pdf",                                   // not absolute
		filepath.Join(f.root, "Invoice 1042.pdf") + "\x00.x", // a NUL
	} {
		if answer := reportTo(t, url, key, location); answer != "want" {
			t.Fatalf("%q: Ori answered %q", location, answer)
		}
		if got := f.lastReported(t); got != "" {
			t.Fatalf("%q was accepted as %q", location, got)
		}
	}
	reportTo(t, url, key, filepath.Join(f.root, "Invoice 1042.pdf"))
	if got := f.lastReported(t); got != "Invoice 1042.pdf" {
		t.Fatalf("the listed file was not accepted: %q", got)
	}
	// The status names the file, never where it is.
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.GetDownloadsBrowser, "", nil)
	if strings.Contains(out.Body.String(), "/") {
		t.Fatalf("a path in the status: %s", out.Body.String())
	}
	// Only the accepted file is offered, and a report changes no mode.
	if notice := f.notice(t, 1); notice.Name != "Invoice 1042.pdf" || f.status(t).Mode != HelpOnBrowser {
		t.Fatalf("after one accepted report: %+v", notice)
	}
}

func TestDownloadsChromeLocationIsBoundToItsExchange(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.add(t, "Replayed.pdf")
	location := filepath.Join(f.root, "Replayed.pdf")

	// A captured exchange, replayed on a new socket, proves nothing.
	first, answer := openChrome(t, url, chromeReportProtocol, key)
	if answer != "want" {
		t.Fatal("no yes")
	}
	captured := first.transcript
	_ = first.c.Close()
	talk, nonce := dialChrome(t, url, chromeReportProtocol, key)
	client := strings.TrimPrefix(captured, chromeReportProtocol+":")
	client = client[strings.LastIndex(client, ":")+1:]
	talk.send(client + ":" + chromeMAC(key, "client:"+captured))
	if _, _, err := talk.c.ReadMessage(); err == nil {
		t.Fatalf("a replayed proof was answered (challenge %s)", nonce)
	}
	// A location signed for another exchange.
	talk, answer = openChrome(t, url, chromeReportProtocol, key)
	if answer != "want" {
		t.Fatal("no yes")
	}
	talk.send(chromeMAC(key, "location:"+captured+":"+location) + ":" + location)
	talk.closed()
	if got := f.lastReported(t); got != "" {
		t.Fatalf("a location from another exchange was accepted: %q", got)
	}
	// The wrong origin never reaches the exchange.
	d := websocket.Dialer{Subprotocols: []string{chromeReportProtocol}}
	for _, origin := range []string{"chrome-extension://amhhnjmofbhfbooglifmahhfjcfhemjo", "http://127.0.0.1"} {
		if _, resp, err := d.Dial(url, http.Header{"Origin": {origin}}); err == nil || resp.StatusCode != http.StatusForbidden {
			t.Fatalf("origin %s was let in", origin)
		}
	}
	if _, resp, err := (&websocket.Dialer{Subprotocols: []string{"ori-v1-visit"}}).Dial(url, http.Header{"Origin": {DownloadsChromeOrigin}}); err == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatal("Observe's protocol was let in")
	}
}

func TestDownloadsChromeDisconnectEndsTheKeyMidExchange(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.add(t, "Late.pdf")
	location := filepath.Join(f.root, "Late.pdf")

	talk, answer := openChrome(t, url, chromeReportProtocol, key)
	if answer != "want" {
		t.Fatal("no yes")
	}
	s := f.h.downloadHelp
	during := s.grantChrome(chromeReportProtocol) // what that exchange holds
	heard, wanted := s.wantsChromeReport(during)
	if !wanted {
		t.Fatal("no yes for the same exchange")
	}
	if status := f.browser(t, f.h.DisconnectDownloadsBrowser); status.Connected || status.Pairing {
		t.Fatalf("after Disconnect: %+v", status)
	}
	if !talk.shut() {
		t.Fatal("Disconnect left the exchange open")
	}
	// Had its location arrived anyway, Ori would refuse it.
	if s.acceptChromeReport(during, heard, location) {
		t.Fatal("accepted after Disconnect")
	}
	s.mu.Lock()
	last := s.chrome.last
	s.mu.Unlock()
	if last != nil {
		t.Fatalf("a last report after Disconnect: %+v", last)
	}
	if answer := reportTo(t, url, key, location); answer != "" {
		t.Fatalf("the old key was answered %q", answer)
	}
	// A code that was waiting dies with the pairing.
	code := f.chromeCode(t)
	f.browser(t, f.h.DisconnectDownloadsBrowser)
	if _, ok := pairWith(t, url, code); ok {
		t.Fatal("a code outlived Disconnect")
	}

	// Disconnect from Chrome: it proves the key, and Ori says it forgot it.
	key = f.pairChrome(t, url)
	if answer := reportTo(t, url, key, location); answer != "want" {
		t.Fatalf("pairing again did not resume the browser help: %q", answer)
	}
	if _, ok := openChrome(t, url, chromeRevokeProtocol, chromeSecret()); ok != "" {
		t.Fatal("revoked without the key")
	}
	if !f.browser(t, nil).Connected {
		t.Fatal("a stranger disconnected Chrome")
	}
	talk, nonce := dialChrome(t, url, chromeRevokeProtocol, key)
	talk.prove(chromeRevokeProtocol, nonce)
	if _, data, err := talk.c.ReadMessage(); err != nil || string(data) != chromeMAC(key, "revoked:"+talk.transcript) {
		t.Fatal("no authenticated confirmation")
	}
	if f.browser(t, nil).Connected {
		t.Fatal("still connected after Chrome disconnected")
	}
	if answer := reportTo(t, url, key, location); answer != "" {
		t.Fatalf("answered after Chrome disconnected: %q", answer)
	}
	if saved, _ := f.h.linkedMoves.chromePairing(); saved != nil {
		t.Fatal("the key is still saved")
	}
}

func TestDownloadsChromeRefusesAFolderPutInPlace(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.add(t, "Swapped.pdf")
	location := filepath.Join(f.root, "Swapped.pdf")

	talk, answer := openChrome(t, url, chromeReportProtocol, key)
	if answer != "want" {
		t.Fatal("no yes")
	}
	// Between Ori's yes and the location, Downloads is replaced by another
	// folder with a file of the same name.
	if err := os.Rename(f.root, f.root+"-moved"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(f.root + "-moved") })
	if err := os.Mkdir(f.root, 0o750); err != nil {
		t.Fatal(err)
	}
	f.add(t, "Swapped.pdf")
	talk.send(chromeMAC(key, "location:"+talk.transcript+":"+location) + ":" + location)
	talk.closed()
	if got := f.lastReported(t); got != "" {
		t.Fatalf("accepted from a replaced folder: %q", got)
	}
	if answer := reportTo(t, url, key, location); answer == "want" {
		t.Fatal("Ori wants reports for a folder it was not paired with")
	}
	// The Mailroom says the pairing can no longer be used, and that browser
	// help waits for it, with nothing offered.
	if status := f.browser(t, nil); !status.Connected || status.Reachable || status.Wants {
		t.Fatalf("a pairing for a replaced folder: %+v", status)
	}
	if status := f.status(t); status.Mode != HelpOnBrowser || status.Browser != browserUnreachable || status.Notice != nil {
		t.Fatalf("browser help with a replaced folder: %+v", status)
	}
}

// Every exchange belongs to an epoch; one that ended is refused even while
// its key is still the pairing, as when Ori stops mid-exchange.
func TestDownloadsChromeAcceptanceNeedsTheLiveEpoch(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.add(t, "Epoch.pdf")
	location := filepath.Join(f.root, "Epoch.pdf")
	s := f.h.downloadHelp
	old := s.grantChrome(chromeReportProtocol)
	if old.key != key {
		t.Fatal("not the saved key")
	}
	heard, wanted := s.wantsChromeReport(old)
	if !wanted {
		t.Fatal("a live exchange was not wanted")
	}
	s.mu.Lock()
	s.endChromeEpoch()
	s.mu.Unlock()
	if _, wanted := s.wantsChromeReport(old); wanted || s.acceptChromeReport(old, heard, location) {
		t.Fatal("an exchange from an ended epoch was answered or accepted")
	}
	if f.lastReported(t) != "" {
		t.Fatal("a last report from an ended epoch")
	}
	live := s.grantChrome(chromeReportProtocol)
	if heard, wanted = s.wantsChromeReport(live); !wanted || !s.acceptChromeReport(live, heard, location) || f.lastReported(t) != "Epoch.pdf" {
		t.Fatal("a live exchange was refused")
	}
}

func TestDownloadsChromeNeedsALiveLink(t *testing.T) {
	f := newHelpFixture(t)
	url := f.chromeURL(t)
	key := f.listenToChrome(t, url)
	f.add(t, "Unlinked.pdf")
	f.update(t, f.id, func(ws *Workspace) error { return ws.DeleteDirectoryReference("project") })
	if answer := reportTo(t, url, key, filepath.Join(f.root, "Unlinked.pdf")); answer != "skip" {
		t.Fatalf("an unlinked Downloads was answered %q", answer)
	}
	if got := f.lastReported(t); got != "" {
		t.Fatalf("accepted without a link: %q", got)
	}
	status := f.browser(t, nil)
	if status.Available || !status.Connected || status.Reachable {
		t.Fatalf("without a link: %+v", status)
	}
	out, _ := proposalCall(t, f.linkedOpenFixture, f.h.PairDownloadsBrowser, "", map[string]any{})
	if out.Code != http.StatusConflict {
		t.Fatalf("a code without a link: %d", out.Code)
	}
	// A reset forgets the pairing with everything else Downloads help keeps.
	if err := f.h.linkedMoves.ResetDownloadHelp(); err != nil {
		t.Fatal(err)
	}
	if saved, _ := f.h.linkedMoves.chromePairing(); saved != nil {
		t.Fatal("a reset kept the pairing")
	}
}

// The ID Chrome gives the unpacked extension comes from its manifest key, and
// it is the one origin the guard admits on this socket.
func TestDownloadsChromeOriginIsTheManifestsID(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "extensions", "downloads", "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	var manifest struct {
		Key         string   `json:"key"`
		Permissions []string `json:"permissions"`
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	der, err := base64.StdEncoding.DecodeString(manifest.Key)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(der)
	id := make([]byte, 32)
	for i, c := range hex.EncodeToString(sum[:16]) {
		n, _ := strconv.ParseUint(string(c), 16, 8)
		id[i] = byte('a' + n)
	}
	if got := "chrome-extension://" + string(id); got != DownloadsChromeOrigin {
		t.Fatalf("the manifest's ID is %s, the guard admits %s", got, DownloadsChromeOrigin)
	}
	if strings.Join(manifest.Permissions, ",") != "downloads,storage" {
		t.Fatalf("permissions %v", manifest.Permissions)
	}
}

// Chrome must outwait Ori's whole exchange. Were it to give up first, Ori could
// keep a key after Chrome had put its earlier one back.
func TestDownloadsChromeOutwaitsOrisExchange(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "extensions", "downloads", "bridge.js"))
	if err != nil {
		t.Fatal(err)
	}
	match := regexp.MustCompile(`(?m)^const LIMIT = (\d+);`).FindSubmatch(data)
	if match == nil {
		t.Fatal("bridge.js names no LIMIT")
	}
	limit, _ := strconv.Atoi(string(match[1]))
	if time.Duration(limit)*time.Millisecond < chromeExchange+3*time.Second {
		t.Fatalf("Chrome gives up after %d ms, Ori's exchange lasts %v", limit, chromeExchange)
	}
}

func TestDownloadsChromeRequestIsExact(t *testing.T) {
	upgrade := func(path, host, peer, origin string) *http.Request {
		r := httptest.NewRequest(http.MethodGet, "http://"+host+path, nil)
		r.RemoteAddr = peer
		r.Header.Set("Origin", origin)
		r.Header.Set("Connection", "Upgrade")
		r.Header.Set("Upgrade", "websocket")
		return r
	}
	const local, peer = "127.0.0.1:8765", "127.0.0.1:50000"
	if !DownloadsChromeRequest(upgrade(DownloadsChromePath, local, peer, DownloadsChromeOrigin)) {
		t.Fatal("the extension's own upgrade was refused")
	}
	for name, r := range map[string]*http.Request{
		"query":        upgrade(DownloadsChromePath+"?x=1", local, peer, DownloadsChromeOrigin),
		"other path":   upgrade("/api/downloads/browser", local, peer, DownloadsChromeOrigin),
		"observe":      upgrade("/api/observe/chrome", local, peer, DownloadsChromeOrigin),
		"localhost":    upgrade(DownloadsChromePath, "localhost:8765", peer, DownloadsChromeOrigin),
		"remote":       upgrade(DownloadsChromePath, local, "192.168.1.9:50000", DownloadsChromeOrigin),
		"other origin": upgrade(DownloadsChromePath, local, peer, "chrome-extension://amhhnjmofbhfbooglifmahhfjcfhemjo"),
		"no upgrade":   upgrade(DownloadsChromePath, local, peer, DownloadsChromeOrigin),
		"a post":       upgrade(DownloadsChromePath, local, peer, DownloadsChromeOrigin),
	} {
		switch name {
		case "no upgrade":
			r.Header.Del("Upgrade")
		case "a post":
			r.Method = http.MethodPost
		}
		if DownloadsChromeRequest(r) {
			t.Errorf("%s was admitted", name)
		}
	}
}
