package personalhqhttp

import (
	"context"
	"net/http"
	"strings"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

type HeadingOutWeather interface {
	LookupTown(context.Context, string) (label string, latitude, longitude float64, err error)
	RainNextHour(context.Context, float64, float64) (bool, error)
}

func (h *Handler) SetHeadingOutWeather(source func() HeadingOutWeather) { h.headingOutWeather = source }

// HeadingOut resolves a town OR checks a confirmed point. Neither operation
// reads the server's location, records a utility invocation or saves a result.
func (h *Handler) HeadingOut(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if h.service == nil || h.headingOutWeather == nil {
		orihttp.ServiceUnavailable(w, "Weather unavailable")
		return
	}
	userID, err := h.currentUserID(r.Context())
	if err != nil {
		orihttp.InternalError(w, "Failed to resolve current user")
		return
	}
	if _, ok := h.designatedHQWorkspaceID(r.Context(), userID, w); !ok {
		return
	}
	var req struct {
		Town      string   `json:"town"`
		Latitude  *float64 `json:"latitude"`
		Longitude *float64 `json:"longitude"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	source := h.headingOutWeather()
	if source == nil {
		orihttp.ServiceUnavailable(w, "Weather unavailable")
		return
	}
	town := strings.TrimSpace(req.Town)
	if town != "" && len(town) <= 240 && req.Latitude == nil && req.Longitude == nil {
		label, lat, lon, err := source.LookupTown(r.Context(), town)
		if err != nil {
			orihttp.ServiceUnavailable(w, "Town lookup unavailable")
			return
		}
		if label == "" {
			orihttp.NotFound(w, "No matching town")
			return
		}
		orihttp.Success(w, map[string]any{"label": label, "latitude": lat, "longitude": lon})
		return
	}
	if town != "" || req.Latitude == nil || req.Longitude == nil || *req.Latitude < -90 || *req.Latitude > 90 || *req.Longitude < -180 || *req.Longitude > 180 {
		orihttp.BadRequest(w, "Enter a town or provide valid coordinates")
		return
	}
	rain, err := source.RainNextHour(r.Context(), *req.Latitude, *req.Longitude)
	if err != nil {
		orihttp.ServiceUnavailable(w, "Forecast unavailable")
		return
	}
	orihttp.Success(w, map[string]bool{"rain": rain})
}
