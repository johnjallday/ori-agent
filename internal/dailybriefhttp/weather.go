package dailybriefhttp

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	orihttp "github.com/johnjallday/ori-agent/internal/http"
)

// WeatherPlaces looks up the town a user typed for the brief's weather.
// Available is false when no weather provider is configured.
type WeatherPlaces interface {
	Available() bool
	LookupPlace(ctx context.Context, town string) (dailybrief.WeatherPlace, error)
}

// SetWeatherPlaces wires the town lookup. Startup wiring only.
func (h *Handler) SetWeatherPlaces(places WeatherPlaces) {
	if h != nil {
		h.weatherPlaces = places
	}
}

// weatherChoiceRequest is the body of a preview or of Add to my brief.
type weatherChoiceRequest struct {
	Mode         string                   `json:"mode"`
	Place        *dailybrief.WeatherPlace `json:"place"`
	RoutineDays  []string                 `json:"routine_days"`
	WindowStart  string                   `json:"window_start"`
	WindowEnd    string                   `json:"window_end"`
	RoutineLabel string                   `json:"routine_label"`
}

func (req weatherChoiceRequest) choice(workspaceID string) dailybrief.WeatherConfig {
	return dailybrief.WeatherConfig{
		WorkspaceID: workspaceID, Mode: dailybrief.WeatherMode(req.Mode), Place: req.Place,
		RoutineDays: req.RoutineDays, WindowStart: req.WindowStart, WindowEnd: req.WindowEnd,
		RoutineLabel: req.RoutineLabel,
	}
}

func (h *Handler) weatherAvailable() bool {
	return h.weatherPlaces != nil && h.weatherPlaces.Available()
}

// respondWeatherError maps weather errors to plain, user-facing answers.
func respondWeatherError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, dailybrief.ErrInvalidWeather):
		orihttp.BadRequest(w, strings.TrimPrefix(err.Error(), dailybrief.ErrInvalidWeather.Error()+": "))
	case errors.Is(err, dailybrief.ErrConfigChanged):
		orihttp.Conflict(w, "Your brief settings changed. Check the preview again.")
	case errors.Is(err, dailybrief.ErrWeatherUnavailable):
		orihttp.ServiceUnavailable(w, "Weather is unavailable")
	default:
		orihttp.InternalError(w, "Daily Brief weather could not be saved")
	}
}

// weatherScope resolves the caller's HQ for a weather request.
func (h *Handler) weatherScope(w http.ResponseWriter, r *http.Request) (userID, workspaceID string, ok bool) {
	w.Header().Set("Cache-Control", "no-store")
	if h.unavailable() {
		orihttp.ServiceUnavailable(w, "daily brief is unavailable")
		return "", "", false
	}
	userID, workspaceID, err := h.currentHQWorkspace(r.Context())
	if err != nil {
		respondHQError(w, err)
		return "", "", false
	}
	return userID, workspaceID, true
}

// GetWeather handles GET /api/personal-hq/brief/weather: the brief's weather
// choice and whether a weather provider is available.
func (h *Handler) GetWeather(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodGet) {
		return
	}
	_, workspaceID, ok := h.weatherScope(w, r)
	if !ok {
		return
	}
	wc, err := h.service.GetWeather(r.Context(), workspaceID)
	if err != nil {
		respondWeatherError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"weather": wc, "available": h.weatherAvailable()})
}

// SaveWeather handles PUT /api/personal-hq/brief/weather: Add to my brief.
// It never changes the brief's schedule.
func (h *Handler) SaveWeather(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPut) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	_, workspaceID, ok := h.weatherScope(w, r)
	if !ok {
		return
	}
	var req weatherChoiceRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	wc, err := h.service.SaveWeather(r.Context(), req.choice(workspaceID))
	if err != nil {
		respondWeatherError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"weather": wc, "available": h.weatherAvailable()})
}

// TurnOffWeather handles DELETE /api/personal-hq/brief/weather: the next brief
// makes no weather request, and the town is forgotten.
func (h *Handler) TurnOffWeather(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodDelete) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	_, workspaceID, ok := h.weatherScope(w, r)
	if !ok {
		return
	}
	wc, err := h.service.TurnOffWeather(r.Context(), workspaceID)
	if err != nil {
		respondWeatherError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"weather": wc, "available": h.weatherAvailable()})
}

// DismissWeatherInvitation handles POST /api/personal-hq/brief/weather/invitation:
// "Not now" on the guide's invitation. No lookup, no brief change.
func (h *Handler) DismissWeatherInvitation(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	_, workspaceID, ok := h.weatherScope(w, r)
	if !ok {
		return
	}
	wc, err := h.service.DismissWeatherInvitation(r.Context(), workspaceID)
	if err != nil {
		respondWeatherError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"weather": wc, "available": h.weatherAvailable()})
}

// LookupWeatherPlace handles POST /api/personal-hq/brief/weather/lookup: the
// provider's best match for a typed town, for the user to confirm. Nothing
// is saved.
func (h *Handler) LookupWeatherPlace(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	if _, _, ok := h.weatherScope(w, r); !ok {
		return
	}
	var req struct {
		Town string `json:"town"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	town := strings.TrimSpace(req.Town)
	if town == "" || utf8.RuneCountInString(town) > 100 {
		orihttp.BadRequest(w, "Enter a town or city")
		return
	}
	if !h.weatherAvailable() {
		orihttp.ServiceUnavailable(w, "Weather is unavailable")
		return
	}
	place, err := h.weatherPlaces.LookupPlace(r.Context(), town)
	if err != nil {
		orihttp.ServiceUnavailable(w, "Town lookup unavailable")
		return
	}
	if place.Label == "" {
		orihttp.NotFound(w, "No matching town")
		return
	}
	orihttp.Success(w, map[string]any{"place": place})
}

// PreviewWeather handles POST /api/personal-hq/brief/weather/preview: the rule
// in plain language, with any schedule mismatch and the change that would fix
// it. Nothing is saved and the provider is not asked.
func (h *Handler) PreviewWeather(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	userID, workspaceID, ok := h.weatherScope(w, r)
	if !ok {
		return
	}
	var req weatherChoiceRequest
	if !orihttp.ParseJSONBody(w, r, &req) {
		return
	}
	preview, err := h.service.PreviewWeather(r.Context(), userID, req.choice(workspaceID))
	if err != nil {
		respondWeatherError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"preview": preview})
}

// ApplyScheduleChange handles POST /api/personal-hq/brief/schedule-change: the
// schedule change a weather preview proposed, applied only when the user asks
// and only against the settings it was computed from.
func (h *Handler) ApplyScheduleChange(w http.ResponseWriter, r *http.Request) {
	if !orihttp.RequireMethod(w, r, http.MethodPost) {
		return
	}
	release, ok := h.enterMutation(w)
	if !ok {
		return
	}
	defer release()
	userID, workspaceID, ok := h.weatherScope(w, r)
	if !ok {
		return
	}
	var proposal dailybrief.ScheduleProposal
	if !orihttp.ParseJSONBody(w, r, &proposal) {
		return
	}
	cfg, err := h.service.ApplyScheduleChange(r.Context(), workspaceID, userID, proposal)
	if err != nil {
		if errors.Is(err, dailybrief.ErrInvalidScheduleTime) {
			orihttp.BadRequest(w, "That time is not valid")
			return
		}
		respondWeatherError(w, err)
		return
	}
	orihttp.Success(w, map[string]any{"config": cfg})
}
