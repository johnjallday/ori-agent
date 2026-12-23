package beeperhttp

import (
	"context"
	"errors"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/beeper"
	"github.com/johnjallday/ori-agent/internal/contactchange"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/platform"
	"github.com/johnjallday/ori-agent/internal/vault"
)

// privacyContactsURL opens System Settings at Privacy & Security › Contacts.
const privacyContactsURL = "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts"

// The routes for changes to your Mac's Contacts app (internal/contactchange).
// The page names a change by its key and sends nothing else: no body is read.
// Only the answers for a change hold a name or a number, and nothing that is
// logged here does.

// SetContactChanges gives the station its changes. Without it there is no line.
func (h *Handler) SetContactChanges(changes *contactchange.Service) { h.changes = changes }

func (h *Handler) forChanges(w http.ResponseWriter, r *http.Request) (string, bool) {
	userID, ok := h.forPerson(w, r)
	if ok && h.changes == nil {
		orihttp.Success(w, contactchange.Line{State: contactchange.StateNone})
		return "", false
	}
	return userID, ok
}

// Changes answers with the line as of the last look.
// GET /api/contacts/changes
func (h *Handler) Changes(w http.ResponseWriter, r *http.Request) {
	if userID, ok := h.forChanges(w, r); ok {
		orihttp.Success(w, h.changes.Line(r.Context(), userID))
	}
}

// LookForChanges reads the numbers and the address book. It asks macOS for
// nothing.
// POST /api/contacts/changes/look
func (h *Handler) LookForChanges(w http.ResponseWriter, r *http.Request) {
	h.answerLine(w, r, h.changes.Look)
}

// AllowContacts makes macOS ask for access to contacts, on the person's press,
// and answers when they did. Nothing else in Ori asks.
// POST /api/contacts/changes/allow
func (h *Handler) AllowContacts(w http.ResponseWriter, r *http.Request) {
	h.answerLine(w, r, h.changes.Allow)
}

func (h *Handler) answerLine(w http.ResponseWriter, r *http.Request, do func(context.Context, string) (contactchange.Line, error)) {
	userID, ok := h.forChanges(w, r)
	if !ok {
		return
	}
	line, err := do(r.Context(), userID)
	if err != nil {
		h.refuseChange(w, err)
		return
	}
	orihttp.Success(w, line)
}

// ReviewChanges answers with the changes to decide on and those Ori made.
// GET /api/contacts/changes/review
func (h *Handler) ReviewChanges(w http.ResponseWriter, r *http.Request) {
	if userID, ok := h.forChanges(w, r); ok {
		orihttp.Success(w, h.changes.Review(r.Context(), userID))
	}
}

// ChangeNotNow puts one change away.
// POST /api/contacts/changes/{key}/not-now
func (h *Handler) ChangeNotNow(w http.ResponseWriter, r *http.Request) {
	h.answerPress(w, r, h.changes.NotNow)
}

// AddChange writes one change, at most once.
// POST /api/contacts/changes/{key}/add
func (h *Handler) AddChange(w http.ResponseWriter, r *http.Request) {
	h.answerPress(w, r, h.changes.Add)
}

// UndoChange takes back what AddChange wrote.
// POST /api/contacts/changes/{key}/undo
func (h *Handler) UndoChange(w http.ResponseWriter, r *http.Request) {
	h.answerPress(w, r, h.changes.Undo)
}

func (h *Handler) answerPress(w http.ResponseWriter, r *http.Request, do func(context.Context, string, string) (contactchange.Done, error)) {
	userID, ok := h.forChanges(w, r)
	if !ok {
		return
	}
	done, err := do(r.Context(), userID, r.PathValue("key"))
	if err != nil {
		h.refuseChange(w, err)
		return
	}
	orihttp.Success(w, done)
}

func (h *Handler) refuseChange(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, contactchange.ErrGone):
		orihttp.NotFound(w, "That change is not there any more.")
	case errors.Is(err, vault.ErrVaultLocked):
		orihttp.Conflict(w, "Ori could not open the vault it keeps this in, so it did nothing.")
	case errors.Is(err, beeper.ErrNotConnected):
		orihttp.Conflict(w, "Beeper isn’t connected any more.")
	case errors.Is(err, context.Canceled):
		orihttp.Conflict(w, "The page was left.")
	default:
		logger.Warn("Contact change request failed", logger.Fields{"error": err.Error()})
		orihttp.Conflict(w, "Ori could not do that. Try again.")
	}
}

// ContactsPrivacySettings opens System Settings where contacts are allowed.
// After a refusal macOS never asks again, so this is the one way back. As with
// OpenBeeper, only a person's own Ori opens anything.
// POST /api/contacts/changes/privacy-settings
func (h *Handler) ContactsPrivacySettings(w http.ResponseWriter, _ *http.Request) {
	if !h.service.Client().Target().Desktop() || platform.DesktopOpenDisabled() {
		platform.DesktopLaunchSkipped("open_url", "System Settings")
		orihttp.Success(w, map[string]bool{"opened": false})
		return
	}
	if err := h.openURL(privacyContactsURL); err != nil {
		orihttp.Conflict(w, "Ori could not open System Settings.")
		return
	}
	orihttp.Success(w, map[string]bool{"opened": true})
}
