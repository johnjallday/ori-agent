package workspace

import (
	"crypto/hmac"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime"
	"net/http"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// chromeStatus is what the Mailroom shows about Chrome. It names the last
// accepted file only, never where it is, and the code only to the page that
// asked for it.
type chromeStatus struct {
	// Folder is where Ori put Downloads for Ori on this Mac, once it did and
	// while Chrome can load it from there.
	Folder string `json:"folder,omitempty"`
	// Available: a linked Downloads on a running Mac can be paired now.
	Available bool `json:"available"`
	Connected bool `json:"connected"`
	// Reachable: the Downloads Chrome is paired with is linked, allowed and the
	// same folder now. Without it Ori answers every report no, and says so.
	Reachable bool `json:"reachable,omitempty"`
	// Wants: Ori asks Chrome for the downloads it finishes now, because "When
	// the browser finishes" is chosen and listens for this pairing. In every
	// other mode Ori turns reports away and the last one stays as it was.
	Wants bool `json:"wants,omitempty"`
	// Pairing: a code is waiting for Chrome, or Chrome is using it.
	Pairing   bool `json:"pairing,omitempty"`
	ExpiresIn int  `json:"expires_in,omitempty"` // seconds the code has left
	// CodeID tells the page whether the waiting code is the one it was shown.
	// It says nothing about the code itself.
	CodeID  string `json:"code_id,omitempty"`
	Failure string `json:"failure,omitempty"` // why the last code did not pair
	Code    string `json:"code,omitempty"`
	Last    *struct {
		Name string    `json:"name"`
		At   time.Time `json:"at"`
	} `json:"last,omitempty"`
}

var errChromeUnreachable = errors.New("downloads unreachable")

// chromeStatus reads the answer now. Callers hold mu.
func (s *downloadHelpService) chromeStatus() (chromeStatus, error) {
	var out chromeStatus
	if !s.running {
		return out, nil
	}
	s.verify()
	s.expireChromeCode()
	pairing, err := s.h.linkedMoves.chromePairing()
	if err != nil {
		return out, err
	}
	out.Available = len(s.links) > 0
	out.Connected = pairing != nil
	if pairing != nil {
		out.Reachable = s.pairedReachable(pairing.RootID)
		t := s.trigger
		out.Wants = out.Reachable && t != nil && t.mode == HelpOnBrowser && hmac.Equal([]byte(t.chrome), []byte(pairing.Key))
	}
	if i := s.chrome.invite; i.code != "" {
		out.Pairing = true
		out.ExpiresIn = int(math.Ceil(i.until.Sub(s.now()).Seconds()))
		out.CodeID = chromeMAC(i.code, "shown")[:12]
	}
	out.Failure = s.chrome.failure
	if last := s.chrome.last; last != nil && out.Connected {
		out.Last = &struct {
			Name string    `json:"name"`
			At   time.Time `json:"at"`
		}{last.name, last.at.UTC()}
	}
	return out, nil
}

// pairChrome makes a new code for the Downloads that speaks first. A working
// pairing keeps working until Chrome has paired again. choose also makes "When
// the browser finishes" the choice once Chrome pairs with this very code.
// Callers hold mu.
func (s *downloadHelpService) pairChrome(choose bool) (string, error) {
	s.verify()
	if len(s.links) == 0 {
		return "", errNoDownloads
	}
	rootID := downloadsRootID(s.links[0].ref.Path)
	if !s.pairedReachable(rootID) {
		return "", errChromeUnreachable
	}
	code := chromeSecret()
	s.chrome.invite = chromeInvite{code: code, rootID: rootID, until: s.now().Add(chromeCodeLifetime), choose: choose}
	s.chrome.failure = ""
	return code, nil
}

// GetDownloadsBrowser handles GET /api/downloads/browser.
func (h *HTTPHandler) GetDownloadsBrowser(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !localProposalRead(r) || r.URL.RawQuery != "" || !h.linkedDesktop {
		orihttp.Forbidden(w, "Use Downloads on this Mac.")
		return
	}
	s := h.downloadHelp
	s.mu.Lock()
	defer s.mu.Unlock()
	status, err := s.chromeStatus()
	if err != nil {
		orihttp.ServiceUnavailable(w, "Couldn’t read the Chrome connection. Try again.")
		return
	}
	status.Folder = h.chromeFolder.Path()
	writeJSON(w, http.StatusOK, status)
}

// browserAction says whether r is one of the page's own Chrome actions, and
// refuses it otherwise. body takes the fields this action has; any other field
// is refused.
func (h *HTTPHandler) browserAction(w http.ResponseWriter, r *http.Request, body any) bool {
	w.Header().Set("Cache-Control", "no-store")
	if !ExactLocalOrigin(r) || !h.linkedDesktop {
		orihttp.Forbidden(w, "Use Downloads on this Mac.")
		return false
	}
	kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	d.DisallowUnknownFields()
	if err != nil || kind != "application/json" || r.URL.RawQuery != "" || d.Decode(body) != nil || d.Decode(new(any)) != io.EOF {
		orihttp.BadRequest(w, "Choose an action for Chrome.")
		return false
	}
	return true
}

// browserRequest does one action on the connection and answers with the new
// status.
func (h *HTTPHandler) browserRequest(w http.ResponseWriter, r *http.Request, body any, act func(*downloadHelpService) (string, error)) {
	if !h.browserAction(w, r, body) {
		return
	}
	s := h.downloadHelp
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.running {
		orihttp.ServiceUnavailable(w, "Downloads help is not running.")
		return
	}
	code, err := act(s)
	switch {
	case errors.Is(err, errNoDownloads):
		orihttp.Conflict(w, "Link Downloads to a workspace first.")
		return
	case errors.Is(err, errChromeUnreachable):
		orihttp.Conflict(w, "Ori can’t reach Downloads now. Check access on your Mac.")
		return
	case err != nil:
		orihttp.ServiceUnavailable(w, "Couldn’t save that. Try again.")
		return
	}
	status, err := s.chromeStatus()
	if err != nil {
		orihttp.ServiceUnavailable(w, "Couldn’t read the Chrome connection. Try again.")
		return
	}
	status.Code, status.Folder = code, h.chromeFolder.Path()
	writeJSON(w, http.StatusOK, status)
}

// PairDownloadsBrowser handles POST /api/downloads/browser/pair: a new code,
// shown once, that works once within five minutes. Only Quick setup's card sends
// choose_browser: its button says what connecting with that code also chooses.
func (h *HTTPHandler) PairDownloadsBrowser(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ChooseBrowser bool `json:"choose_browser"`
	}
	h.browserRequest(w, r, &body, func(s *downloadHelpService) (string, error) { return s.pairChrome(body.ChooseBrowser) })
}

// CancelDownloadsBrowser handles POST /api/downloads/browser/cancel: the code
// stops working, and the pairing, if any, stays.
func (h *HTTPHandler) CancelDownloadsBrowser(w http.ResponseWriter, r *http.Request) {
	h.browserRequest(w, r, &struct{}{}, func(s *downloadHelpService) (string, error) {
		s.chrome.invite, s.chrome.failure = chromeInvite{}, ""
		return "", nil
	})
}

// DisconnectDownloadsBrowser handles POST /api/downloads/browser/disconnect:
// the key, the code and every open exchange end here, whatever Chrome keeps.
func (h *HTTPHandler) DisconnectDownloadsBrowser(w http.ResponseWriter, r *http.Request) {
	h.browserRequest(w, r, &struct{}{}, func(s *downloadHelpService) (string, error) { return "", s.forgetChrome() })
}
