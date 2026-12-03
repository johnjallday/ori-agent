package dailybrief

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

var _ WeatherStore = (*SQLiteStore)(nil)

// GetWeather returns the HQ brief's weather choice, or a disabled one.
func (s *SQLiteStore) GetWeather(ctx context.Context, workspaceID string) (*WeatherConfig, error) {
	var wc WeatherConfig
	var enabled, dismissed int
	var mode, label, tz, country, daysJSON string
	var lat, lon sql.NullFloat64
	err := s.db.QueryRowContext(ctx, `
		SELECT workspace_id, enabled, mode, place_label, latitude, longitude, place_timezone, country_code,
			routine_days, window_start, window_end, routine_label, invitation_dismissed, updated_at
		FROM daily_brief_weather WHERE workspace_id = ?
	`, workspaceID).Scan(&wc.WorkspaceID, &enabled, &mode, &label, &lat, &lon, &tz, &country,
		&daysJSON, &wc.WindowStart, &wc.WindowEnd, &wc.RoutineLabel, &dismissed, &wc.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return &WeatherConfig{WorkspaceID: workspaceID}, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to get daily brief weather: %w", err)
	}
	wc.Enabled = enabled != 0
	wc.InvitationDismissed = dismissed != 0
	wc.Mode = WeatherMode(mode)
	if label != "" && lat.Valid && lon.Valid {
		wc.Place = &WeatherPlace{Label: label, Latitude: lat.Float64, Longitude: lon.Float64, Timezone: tz, CountryCode: country}
	}
	_ = json.Unmarshal([]byte(daysJSON), &wc.RoutineDays)
	if wc.Place == nil {
		// A choice without its town cannot ask for a forecast.
		wc.Enabled = false
	}
	return &wc, nil
}

// UpsertWeather replaces the HQ brief's weather choice.
func (s *SQLiteStore) UpsertWeather(ctx context.Context, wc *WeatherConfig) error {
	daysJSON, err := json.Marshal(emptySlice(wc.RoutineDays))
	if err != nil {
		return fmt.Errorf("failed to encode weather days: %w", err)
	}
	var label, tz, country string
	var lat, lon any
	if wc.Place != nil {
		label, tz, country = wc.Place.Label, wc.Place.Timezone, wc.Place.CountryCode
		lat, lon = wc.Place.Latitude, wc.Place.Longitude
	}
	wc.UpdatedAt = time.Now().UTC()
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO daily_brief_weather
			(workspace_id, enabled, mode, place_label, latitude, longitude, place_timezone, country_code,
			 routine_days, window_start, window_end, routine_label, invitation_dismissed, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(workspace_id) DO UPDATE SET
			enabled = excluded.enabled, mode = excluded.mode, place_label = excluded.place_label,
			latitude = excluded.latitude, longitude = excluded.longitude,
			place_timezone = excluded.place_timezone, country_code = excluded.country_code,
			routine_days = excluded.routine_days, window_start = excluded.window_start,
			window_end = excluded.window_end, routine_label = excluded.routine_label,
			invitation_dismissed = excluded.invitation_dismissed, updated_at = excluded.updated_at
	`, wc.WorkspaceID, boolToInt(wc.Enabled), string(wc.Mode), label, lat, lon, tz, country,
		string(daysJSON), wc.WindowStart, wc.WindowEnd, wc.RoutineLabel, boolToInt(wc.InvitationDismissed), wc.UpdatedAt)
	if err != nil {
		return fmt.Errorf("failed to save daily brief weather: %w", err)
	}
	return nil
}
