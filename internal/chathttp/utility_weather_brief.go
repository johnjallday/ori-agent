package chathttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
)

// The Daily Brief's weather: the confirmed town for a brief, and the forecast
// a brief checks when it is prepared. Neither reads the device's location.

// LookupPlace returns Open-Meteo's best match for a town the user typed. A
// place with an empty Label means no match.
func (a *OpenMeteoWeatherAdapter) LookupPlace(ctx context.Context, town string) (dailybrief.WeatherPlace, error) {
	data, err := a.geocodeLocation(ctx, town)
	if err != nil {
		// Transport errors can include the provider URL and the query.
		return dailybrief.WeatherPlace{}, errors.New("town lookup unavailable")
	}
	if len(data.Results) == 0 {
		return dailybrief.WeatherPlace{}, nil
	}
	p := data.Results[0]
	return dailybrief.WeatherPlace{
		Label:       formatWeatherLocation(p.Name, p.Admin1, p.Country),
		Latitude:    *p.Latitude,
		Longitude:   *p.Longitude,
		Timezone:    strings.TrimSpace(p.Timezone),
		CountryCode: strings.TrimSpace(p.CountryCode),
	}, nil
}

type briefForecastResponse struct {
	Hourly struct {
		Time    []int64    `json:"time"`
		Rain    []*float64 `json:"rain"`
		Showers []*float64 `json:"showers"`
	} `json:"hourly"`
	Daily struct {
		Time        []int64    `json:"time"`
		WeatherCode []*float64 `json:"weather_code"`
		MaxC        []*float64 `json:"temperature_2m_max"`
		MinC        []*float64 `json:"temperature_2m_min"`
		PrecipMax   []*float64 `json:"precipitation_probability_max"`
	} `json:"daily"`
}

// Forecast implements dailybrief.WeatherForecaster. It returns the series as
// the provider sent it; the brief decides what is complete.
func (a *OpenMeteoWeatherAdapter) Forecast(ctx context.Context, q dailybrief.ForecastQuery) (dailybrief.ForecastSeries, error) {
	if a == nil || a.HTTPClient == nil {
		return dailybrief.ForecastSeries{}, ErrUtilityProviderUnavailable
	}
	query := url.Values{
		// Two decimals (about a kilometre) is enough for a town's forecast.
		"latitude":   {fmt.Sprintf("%.2f", q.Latitude)},
		"longitude":  {fmt.Sprintf("%.2f", q.Longitude)},
		"timezone":   {q.Timezone},
		"start_date": {q.StartDate},
		"end_date":   {q.EndDate},
		"timeformat": {"unixtime"},
	}
	if q.Hourly {
		query.Set("hourly", "rain,showers")
	}
	if q.Daily {
		query.Set("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max")
	}
	body, err := a.doJSONRequest(ctx, a.ForecastURL, query)
	if err != nil {
		// Never pass on the transport error: it can include the checked point.
		return dailybrief.ForecastSeries{}, errors.New("forecast unavailable")
	}
	var data briefForecastResponse
	if err := json.Unmarshal(body, &data); err != nil {
		return dailybrief.ForecastSeries{}, errors.New("invalid forecast")
	}
	series := dailybrief.ForecastSeries{
		HourlyTime:         data.Hourly.Time,
		HourlyRain:         data.Hourly.Rain,
		HourlyShowers:      data.Hourly.Showers,
		DailyTime:          data.Daily.Time,
		DailyMaxC:          data.Daily.MaxC,
		DailyMinC:          data.Daily.MinC,
		DailyPrecipPercent: data.Daily.PrecipMax,
	}
	for _, code := range data.Daily.WeatherCode {
		condition := ""
		if code != nil && *code >= 0 && *code == float64(int(*code)) {
			if text := openMeteoWeatherCodeToText(int(*code)); text != "Unknown" {
				condition = text
			}
		}
		series.DailyCondition = append(series.DailyCondition, condition)
	}
	return series, nil
}
