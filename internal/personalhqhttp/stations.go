package personalhqhttp

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// BuildStation adds a building to the current user's HQ, not an installation
// or a connector. The caller's workspace ID is a stale-tab guard, not authority.
func (h *Handler) BuildStation(w http.ResponseWriter, r *http.Request) {
	var req struct {
		WorkspaceID string `json:"workspace_id"`
		Station     string `json:"station"`
	}
	if !orihttp.RequireMethod(w, r, http.MethodPost) || !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	switch req.Station {
	case "email", "calendar-ops", "daily-brief", "watchtower", "memory":
	default:
		orihttp.BadRequest(w, "Unknown HQ station")
		return
	}
	if h == nil || h.service == nil || h.stationStore == nil {
		orihttp.ServiceUnavailable(w, "HQ stations unavailable")
		return
	}
	userID, err := h.currentUserID(r.Context())
	if err != nil {
		orihttp.InternalError(w, "Could not resolve current user")
		return
	}
	status, err := h.service.Status(r.Context(), userID)
	if err != nil {
		orihttp.InternalError(w, "Could not verify Personal HQ")
		return
	}
	if !status.Valid || status.WorkspaceID != req.WorkspaceID {
		orihttp.Conflict(w, "Personal HQ changed; reload before building")
		return
	}

	var built []string
	unchanged := errors.New("already built")
	invalid := errors.New("HQ station record unavailable")
	err = h.stationStore.Update(req.WorkspaceID, func(ws *workspace.Workspace) error {
		raw, ok := ws.SharedData[personalhq.BuiltStationsKey]
		if !ok {
			return unchanged
		} // Legacy grounds already have every building.
		data, err := json.Marshal(raw)
		if err != nil || json.Unmarshal(data, &built) != nil || built == nil {
			return invalid
		}
		if slices.Contains(built, req.Station) {
			return unchanged
		}
		built = append(built, req.Station)
		ws.SharedData[personalhq.BuiltStationsKey] = built
		return nil
	})
	if err != nil && !errors.Is(err, unchanged) {
		orihttp.InternalError(w, "Could not save station membership")
		return
	}
	orihttp.Success(w, map[string]any{"built_stations": built})
}

func (h *Handler) SetStationStore(store workspace.Store) { h.stationStore = store }
