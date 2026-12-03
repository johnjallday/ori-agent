package server

import (
	"context"
	"time"

	"github.com/johnjallday/ori-agent/internal/chathttp"
	"github.com/johnjallday/ori-agent/internal/config"
	"github.com/johnjallday/ori-agent/internal/dailybrief"
)

// briefWeatherProvider is the Daily Brief's weather provider: the same
// configured Open-Meteo adapter Heading out uses, read from the current
// utility settings on every call, so turning utilities off (or pointing them at
// another endpoint) takes effect without a restart.
type briefWeatherProvider struct {
	configManager *config.Manager
}

func (p briefWeatherProvider) adapter() *chathttp.OpenMeteoWeatherAdapter {
	if p.configManager == nil {
		return nil
	}
	settings := p.configManager.Get().Utility
	if !settings.Enabled {
		return nil
	}
	return configuredWeatherAdapter(settings, 8*time.Second)
}

// Available reports whether a weather provider is configured.
func (p briefWeatherProvider) Available() bool { return p.adapter() != nil }

// LookupPlace implements dailybriefhttp.WeatherPlaces.
func (p briefWeatherProvider) LookupPlace(ctx context.Context, town string) (dailybrief.WeatherPlace, error) {
	adapter := p.adapter()
	if adapter == nil {
		return dailybrief.WeatherPlace{}, dailybrief.ErrWeatherUnavailable
	}
	return adapter.LookupPlace(ctx, town)
}

// Forecast implements dailybrief.WeatherForecaster.
func (p briefWeatherProvider) Forecast(ctx context.Context, q dailybrief.ForecastQuery) (dailybrief.ForecastSeries, error) {
	adapter := p.adapter()
	if adapter == nil {
		return dailybrief.ForecastSeries{}, dailybrief.ErrWeatherUnavailable
	}
	return adapter.Forecast(ctx, q)
}

// briefWeatherReport reads the HQ brief's weather choice and checks it for
// the brief being generated. A store read failure means no weather section,
// never a guessed one.
func briefWeatherReport(ctx context.Context, store dailybrief.WeatherStore, forecaster dailybrief.WeatherForecaster,
	req dailybrief.GenerationRequest, cfg dailybrief.Config, now time.Time) *dailybrief.BriefWeather {
	if store == nil {
		return nil
	}
	wc, err := store.GetWeather(ctx, cfg.WorkspaceID)
	if err != nil {
		return nil
	}
	return dailybrief.BuildWeatherReport(ctx, forecaster, wc, cfg, req.LocalDate, now)
}
