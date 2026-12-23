package settingshttp

import (
	"fmt"
	"net/http"
	"time"

	"github.com/johnjallday/ori-agent/internal/config"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// VaultIdleResponse describes how long a browser may go without using a vault
// before its password is asked for again. Minutes is left out for never.
type VaultIdleResponse struct {
	Minutes        int  `json:"minutes,omitempty"`
	Never          bool `json:"never"`
	DefaultMinutes int  `json:"default_minutes"`
}

// SetVaultIdleUpdater sets what applies a saved idle time to the running
// process, for the browsers that typed a password already too.
func (h *Handler) SetVaultIdleUpdater(fn func(time.Duration)) {
	h.vaultIdleUpdater = fn
}

// VaultIdleSettingsHandler reads and saves the vaults' idle time.
func (h *Handler) VaultIdleSettingsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		orihttp.WriteJSON(w, vaultIdleResponse(h.configManager.GetVaultIdleTime()))

	case http.MethodPost:
		var req struct {
			Minutes *int `json:"minutes"`
			Never   bool `json:"never"`
		}
		if !orihttp.ParseJSONBody(w, r, &req) {
			return
		}
		// Never is said in so many words. A request with no usable time must
		// not switch the question off.
		if req.Never == (req.Minutes != nil) || !req.Never && (*req.Minutes < 1 || *req.Minutes > config.MaxVaultIdleMinutes) {
			_ = orihttp.RespondError(w, http.StatusBadRequest, fmt.Sprintf("Choose 1 to %d minutes, or never.", config.MaxVaultIdleMinutes))
			return
		}
		var idle time.Duration
		if !req.Never {
			idle = time.Duration(*req.Minutes) * time.Minute
		}

		// Saved and applied as one step, so that of two requests at once the
		// one that is saved is also the one that holds.
		h.vaultIdleMu.Lock()
		defer h.vaultIdleMu.Unlock()
		if err := h.configManager.SaveVaultIdleTime(idle); err != nil {
			orihttp.InternalError(w, err.Error())
			return
		}
		if h.vaultIdleUpdater != nil {
			h.vaultIdleUpdater(idle)
		}
		orihttp.WriteJSON(w, vaultIdleResponse(idle))

	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func vaultIdleResponse(idle time.Duration) VaultIdleResponse {
	return VaultIdleResponse{
		Minutes:        int(idle / time.Minute),
		Never:          idle == 0,
		DefaultMinutes: int(config.DefaultVaultIdleTime / time.Minute),
	}
}
