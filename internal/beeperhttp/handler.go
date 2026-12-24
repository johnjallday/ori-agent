// Package beeperhttp serves the HQ's Contacts station: whether Beeper Desktop
// answers on this Mac, connecting to it, and which of its accounts Ori may
// read. No answer here holds a token, or Beeper's own ID for an account.
package beeperhttp

import (
	"context"
	"errors"
	"fmt"
	"html"
	"net"
	"net/http"
	"slices"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/briefcontacts"
	"github.com/johnjallday/ori-agent/internal/contactchange"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/userprofile"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// CallbackPath is where Beeper sends the browser with its answer.
const CallbackPath = "/api/contacts/callback"

// beeperApp is the name Beeper Desktop's application has on this Mac.
const beeperApp = "Beeper Desktop"

// Handler answers the station's routes.
type Handler struct {
	service  *beeper.Service
	provider userprofile.UserProvider
	openApp  func(name string) error
	openURL  func(url string) error
	cards    MessageCards
	changes  *contactchange.Service

	// The Contacts section of today's brief (brief.go).
	briefRows *briefcontacts.Service
	today     func(ctx context.Context) (briefcontacts.Today, error)
}

// NewHandler returns a handler over service. The connection belongs to the
// person provider names.
func NewHandler(service *beeper.Service, provider userprofile.UserProvider) *Handler {
	if provider == nil {
		provider = userprofile.LocalUserProvider{}
	}
	return &Handler{service: service, provider: provider, openApp: platform.OpenApplication, openURL: platform.OpenURL}
}

// Service is the connection the station's routes act on.
func (h *Handler) Service() *beeper.Service { return h.service }

func (h *Handler) userID(ctx context.Context) (string, error) {
	userID, err := h.provider.CurrentUserID(ctx)
	if err == nil && userID == "" {
		userID = userprofile.LocalUserID
	}
	return userID, err
}

// forPerson resolves the person, or answers the request itself.
func (h *Handler) forPerson(w http.ResponseWriter, r *http.Request) (string, bool) {
	w.Header().Set("Cache-Control", "no-store")
	userID, err := h.userID(r.Context())
	if err != nil {
		orihttp.InternalError(w, "Ori could not tell whose connection this is.")
		return "", false
	}
	return userID, true
}

// Status says what the station shows. It only reads.
// GET /api/contacts/status
func (h *Handler) Status(w http.ResponseWriter, r *http.Request) {
	if userID, ok := h.forPerson(w, r); ok {
		orihttp.Success(w, h.service.Status(r.Context(), userID))
	}
}

// OpenBeeper opens Beeper Desktop on the person's press. Only the Ori that
// talks to Beeper Desktop opens it: a test that calls every route must not put
// the application on somebody's screen. ORI_NO_DESKTOP_OPEN stops it as well.
// POST /api/contacts/open-beeper
func (h *Handler) OpenBeeper(w http.ResponseWriter, _ *http.Request) {
	if !h.service.Client().Target().Desktop() {
		platform.DesktopLaunchSkipped("open_application", beeperApp)
		orihttp.Success(w, map[string]bool{"opened": false})
		return
	}
	if err := h.openApp(beeperApp); err != nil {
		logger.Warn("Could not open Beeper", logger.Fields{"error": err.Error()})
		orihttp.Conflict(w, "Ori could not open Beeper. Check that it is installed on this Mac.")
		return
	}
	orihttp.Success(w, map[string]bool{"opened": true})
}

// CallbackAddress is the address Beeper answers to: this Ori under the name
// the person opened it by. Beeper takes only loopback names. ok is false for
// any other.
func CallbackAddress(r *http.Request) (address string, ok bool) {
	host, port, err := net.SplitHostPort(r.Host)
	if err != nil {
		return "", false // no port: not an address Ori serves
	}
	if r.TLS != nil || !slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, host) {
		return "http://" + net.JoinHostPort("localhost", port), false
	}
	return "http://" + net.JoinHostPort(host, port) + CallbackPath, true
}

// Connect starts a request and answers with the address of Beeper's page. The
// station opens it; the server opens nothing.
// POST /api/contacts/connect
func (h *Handler) Connect(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.forPerson(w, r)
	if !ok {
		return
	}
	address, ok := CallbackAddress(r)
	if !ok {
		message := "Ori can’t connect to Beeper from here."
		if address != "" {
			message += " Open " + address + " on this Mac and connect there."
		}
		orihttp.Conflict(w, message)
		return
	}
	page, err := h.service.Connect(r.Context(), userID, address)
	if err != nil {
		h.refuse(w, "connect", err)
		return
	}
	orihttp.Success(w, map[string]string{"approval_url": page})
}

// CancelConnect gives up the request that waits for the person's press.
// DELETE /api/contacts/connect
func (h *Handler) CancelConnect(w http.ResponseWriter, r *http.Request) {
	if userID, ok := h.forPerson(w, r); ok {
		h.service.Cancel(userID)
		orihttp.Success(w, h.service.Status(r.Context(), userID))
	}
}

// Choose keeps which accounts Ori may read.
// PUT /api/contacts/accounts
func (h *Handler) Choose(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.forPerson(w, r)
	if !ok {
		return
	}
	var req struct {
		Accounts []string `json:"accounts"`
	}
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	if err := h.service.Choose(r.Context(), userID, req.Accounts); err != nil {
		h.refuse(w, "choose accounts", err)
		return
	}
	orihttp.Success(w, h.service.Status(r.Context(), userID))
}

// Unlock opens the vault that holds the connection, on the person's press.
// POST /api/contacts/unlock
func (h *Handler) Unlock(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.forPerson(w, r)
	if !ok {
		return
	}
	if err := h.service.Unlock(r.Context(), userID); err != nil {
		logger.Warn("Could not unlock the vault for the Contacts station", logger.Fields{"error": err.Error()})
		orihttp.Conflict(w, "Ori could not unlock that vault. Try again, or disconnect and connect Beeper again.")
		return
	}
	orihttp.Success(w, h.service.Status(r.Context(), userID))
}

// Disconnect ends the connection at Beeper and forgets it here.
// DELETE /api/contacts/connection
func (h *Handler) Disconnect(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.forPerson(w, r)
	if !ok {
		return
	}
	if err := h.service.Disconnect(r.Context(), userID); err != nil {
		h.refuse(w, "disconnect", err)
		return
	}
	orihttp.Success(w, h.service.Status(r.Context(), userID))
}

// refuse answers a press that did not work, in words for the person.
func (h *Handler) refuse(w http.ResponseWriter, action string, err error) {
	message := "Ori could not do that. Try again."
	var sayHi SayHiRefusal
	switch {
	case errors.As(err, &sayHi):
		message = string(sayHi)
	case errors.Is(err, beeper.ErrNotListed):
		message = notListed
	case errors.Is(err, beeper.ErrChatGone):
		message = "This chat is no longer in Beeper."
	case errors.Is(err, beeper.ErrChatChanged):
		message = "This is no longer a chat with only this person."
	case errors.Is(err, beeper.ErrChatReadOnly):
		message = "This chat takes no messages."
	case errors.Is(err, beeper.ErrNotConnected):
		message = "Beeper isn’t connected any more."
	case errors.Is(err, beeper.ErrClosed):
		message = "Beeper isn’t open."
	case errors.Is(err, beeper.ErrSlow):
		message = "Beeper isn’t answering. Try again."
	case errors.Is(err, beeper.ErrUnexpected):
		message = "Beeper answered in a way Ori doesn’t understand."
	case errors.Is(err, beeper.ErrTokenRefused):
		message = "Beeper no longer lets Ori read. Reconnect Beeper."
	case errors.Is(err, beeper.ErrReplaced):
		message = "The connection changed meanwhile. Look again."
	case errors.Is(err, beeper.ErrNoChoice):
		message = "Tick at least one account."
	case errors.Is(err, vault.ErrVaultLocked):
		message = "The vault that holds your Beeper connection is locked."
	default:
		logger.Warn("Contacts station request failed", logger.Fields{"action": action, "error": err.Error()})
	}
	orihttp.Conflict(w, message)
}

// Callback takes Beeper's one answer to the request this Ori started, checked
// by its state. Any other call changes nothing.
// GET /api/contacts/callback
func (h *Handler) Callback(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.forPerson(w, r)
	if !ok {
		return
	}
	query := r.URL.Query()
	notice, err := h.service.Finish(r.Context(), userID, query.Get("state"), query.Get("code"), query.Get("error"))
	if err != nil {
		writePage(w, http.StatusBadRequest, "Nothing changed", "Ori is not waiting for this answer, so it connected and sent nothing. Go back to Ori and try again.")
		return
	}
	switch notice {
	case "":
		writePage(w, http.StatusOK, "Connected", "Ori can read from Beeper. Close this tab and go back to Ori to choose your accounts.")
	case beeper.NoticeSend:
		writePage(w, http.StatusOK, "Back to Ori", "Your message’s card in Ori says how it went. You can close this tab.")
	case beeper.NoticeRefused:
		writePage(w, http.StatusOK, "Not connected", "You said no in Beeper, so Ori has no access. You can close this tab.")
	default:
		writePage(w, http.StatusOK, "Not connected", "Ori did not connect to Beeper. Go back to Ori to see why.")
	}
}

func writePage(w http.ResponseWriter, status int, title, message string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	// The address of this page holds the code Beeper sent.
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(status)
	orihttp.WriteHTML(w, fmt.Sprintf(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>%[1]s</title>
</head>
<body style="font: 15px/1.5 system-ui, sans-serif; padding: 32px; max-width: 480px; margin: 0 auto;">
  <h1>%[1]s</h1>
  <p>%[2]s</p>
</body>
</html>`, html.EscapeString(title), html.EscapeString(message)))
}
