// Package beeperhttp serves the HQ's Contacts station: whether Beeper Desktop
// answers on this Mac, and opening it.
package beeperhttp

import (
	"context"
	"errors"
	"net/http"

	"github.com/johnjallday/ori-agent/internal/beeper"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/logger"
	"github.com/johnjallday/ori-agent/internal/platform"
)

// beeperApp is the name Beeper Desktop's application has on this Mac.
const beeperApp = "Beeper Desktop"

// Handler answers the station's routes.
type Handler struct {
	client  *beeper.Client
	openApp func(name string) error
}

// NewHandler returns a handler that looks for Beeper through client.
func NewHandler(client *beeper.Client) *Handler {
	return &Handler{client: client, openApp: platform.OpenApplication}
}

type statusResponse struct {
	State string `json:"state"`
}

// Status says what the station shows. It only reads.
// GET /api/contacts/status
func (h *Handler) Status(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	orihttp.Success(w, statusResponse{State: h.state(r.Context())})
}

func (h *Handler) state(ctx context.Context) string {
	switch err := h.client.Open(ctx); {
	case err == nil:
		return "connect"
	case errors.Is(err, beeper.ErrClosed):
		return "closed"
	case errors.Is(err, beeper.ErrSlow):
		return "slow"
	default:
		return "unexpected"
	}
}

// OpenBeeper opens Beeper Desktop on the person's press. Only the Ori that
// talks to Beeper Desktop opens it: a test that calls every route must not put
// the application on somebody's screen. ORI_NO_DESKTOP_OPEN stops it as well.
// POST /api/contacts/open-beeper
func (h *Handler) OpenBeeper(w http.ResponseWriter, _ *http.Request) {
	if !h.client.Target().Desktop() {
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
