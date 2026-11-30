package server

import (
	"context"
	"net/http"
	"strings"
	"time"

	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

type headingOutWeather interface {
	LookupTown(context.Context, string) (label string, latitude, longitude float64, err error)
	RainNextHour(context.Context, float64, float64) (bool, error)
}

func (s *Server) headingOut(w http.ResponseWriter, r *http.Request) {
	var source headingOutWeather
	if s.Core != nil && s.Core.ConfigManager != nil {
		settings := s.Core.ConfigManager.Get().Utility
		if settings.Enabled {
			source = configuredWeatherAdapter(settings, 8*time.Second)
		}
	}
	serveHeadingOut(w, r, source)
}

// A Home utility, independent of any workspace or assistant. Neither operation
// reads the server's location, records a utility invocation or saves a result.
func serveHeadingOut(w http.ResponseWriter, r *http.Request, source headingOutWeather) {
	w.Header().Set("Cache-Control", "no-store")
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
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
