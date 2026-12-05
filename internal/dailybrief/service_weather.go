package dailybrief

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// SetWeatherStore wires the weather choice's storage. Initialization only.
func (s *Service) SetWeatherStore(store WeatherStore) { s.weather = store }

// SetOnWeatherEnabled registers a callback fired after a save leaves weather
// turned on in a brief, from the guide or from the brief's settings alike.
func (s *Service) SetOnWeatherEnabled(fn func(workspaceID string)) { s.onWeatherEnabled = fn }

// SetOnWeatherInvitationDismissed registers a callback fired after "Not now"
// on the guide's weather invitation is recorded.
func (s *Service) SetOnWeatherInvitationDismissed(fn func(workspaceID string)) {
	s.onWeatherInvitationDismissed = fn
}

// GetWeather returns the HQ brief's weather choice (disabled when none).
func (s *Service) GetWeather(ctx context.Context, workspaceID string) (*WeatherConfig, error) {
	if s.weather == nil {
		return nil, ErrWeatherUnavailable
	}
	return s.weather.GetWeather(ctx, workspaceID)
}

// SaveWeather validates and stores the choice the user added to the brief,
// keeping the guide invitation's state. It never changes the brief schedule.
func (s *Service) SaveWeather(ctx context.Context, choice WeatherConfig) (*WeatherConfig, error) {
	if s.weather == nil {
		return nil, ErrWeatherUnavailable
	}
	release, err := s.enterMutation()
	if err != nil {
		return nil, err
	}
	defer release()
	current, err := s.weather.GetWeather(ctx, choice.WorkspaceID)
	if err != nil {
		return nil, err
	}
	choice.InvitationDismissed = current.InvitationDismissed
	normalized, err := NormalizeWeatherChoice(choice)
	if err != nil {
		return nil, err
	}
	if err := s.weather.UpsertWeather(ctx, &normalized); err != nil {
		return nil, err
	}
	saved, err := s.weather.GetWeather(ctx, normalized.WorkspaceID)
	if err == nil && saved != nil && saved.Enabled && s.onWeatherEnabled != nil {
		// After the store's own write; the hook only records progress elsewhere.
		s.onWeatherEnabled(saved.WorkspaceID)
	}
	return saved, err
}

// TurnOffWeather removes weather from the brief and forgets the town and the
// window. The next brief makes no weather request.
func (s *Service) TurnOffWeather(ctx context.Context, workspaceID string) (*WeatherConfig, error) {
	return s.updateWeather(ctx, workspaceID, func(current *WeatherConfig) *WeatherConfig {
		return &WeatherConfig{WorkspaceID: current.WorkspaceID, InvitationDismissed: current.InvitationDismissed}
	})
}

// DismissWeatherInvitation records "Not now" on the guide's invitation. It
// changes nothing about the brief and makes no lookup.
func (s *Service) DismissWeatherInvitation(ctx context.Context, workspaceID string) (*WeatherConfig, error) {
	saved, err := s.updateWeather(ctx, workspaceID, func(current *WeatherConfig) *WeatherConfig {
		next := *current
		next.InvitationDismissed = true
		return &next
	})
	if err == nil && s.onWeatherInvitationDismissed != nil {
		s.onWeatherInvitationDismissed(strings.TrimSpace(workspaceID))
	}
	return saved, err
}

func (s *Service) updateWeather(ctx context.Context, workspaceID string, change func(*WeatherConfig) *WeatherConfig) (*WeatherConfig, error) {
	if s.weather == nil {
		return nil, ErrWeatherUnavailable
	}
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return nil, ErrWorkspaceIDRequired
	}
	release, err := s.enterMutation()
	if err != nil {
		return nil, err
	}
	defer release()
	current, err := s.weather.GetWeather(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	next := change(current)
	if err := s.weather.UpsertWeather(ctx, next); err != nil {
		return nil, err
	}
	return s.weather.GetWeather(ctx, workspaceID)
}

// briefConfigOrDefaults reads the brief config, or the defaults a brand-new
// HQ would get (config revision 0).
func (s *Service) briefConfigOrDefaults(ctx context.Context, workspaceID, userID string) (Config, error) {
	cfg, err := s.store.GetConfig(ctx, workspaceID)
	if errors.Is(err, ErrConfigNotFound) {
		return NormalizeConfig(Config{WorkspaceID: workspaceID, UserID: userID})
	}
	if err != nil {
		return Config{}, err
	}
	return *cfg, nil
}

// PreviewWeather validates a choice and describes it against the brief's
// current schedule, without saving anything or asking the provider.
func (s *Service) PreviewWeather(ctx context.Context, userID string, choice WeatherConfig) (WeatherPreview, error) {
	normalized, err := NormalizeWeatherChoice(choice)
	if err != nil {
		return WeatherPreview{}, err
	}
	cfg, err := s.briefConfigOrDefaults(ctx, normalized.WorkspaceID, userID)
	if err != nil {
		return WeatherPreview{}, err
	}
	return PreviewWeather(cfg, normalized), nil
}

// ApplyScheduleChange applies a schedule change the user accepted from a
// weather preview, and nothing else. It refuses with ErrConfigChanged when
// the brief's settings changed after the preview was computed.
func (s *Service) ApplyScheduleChange(ctx context.Context, workspaceID, userID string, proposal ScheduleProposal) (*Config, error) {
	release, err := s.enterMutation()
	if err != nil {
		return nil, err
	}
	defer release()
	cfg, err := s.briefConfigOrDefaults(ctx, workspaceID, userID)
	if err != nil {
		return nil, err
	}
	if proposal.ConfigRevision != cfg.ConfigRevision {
		return nil, ErrConfigChanged
	}
	if !proposal.EnableSchedule && len(proposal.AddDays) == 0 && strings.TrimSpace(proposal.ScheduleTime) == "" {
		return nil, fmt.Errorf("%w: nothing to change", ErrInvalidWeather)
	}
	if countValidDays(proposal.AddDays) < 0 {
		return nil, fmt.Errorf("%w: unknown day", ErrInvalidWeather)
	}
	next := ApplyScheduleProposal(cfg, proposal)
	if next.UserID == "" {
		next.UserID = userID
	}
	normalized, err := NormalizeConfig(next)
	if err != nil {
		return nil, err
	}
	if err := s.store.UpsertConfig(ctx, &normalized); err != nil {
		return nil, err
	}
	return s.store.GetConfig(ctx, normalized.WorkspaceID)
}
