package chathttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"time"
)

// LookupTown returns Open-Meteo's best match for confirmation. An empty name
// means no match; it is safe to ask for a corrected spelling.
func (a *OpenMeteoWeatherAdapter) LookupTown(ctx context.Context, town string) (string, float64, float64, error) {
	data, err := a.geocodeLocation(ctx, town)
	if err != nil || len(data.Results) == 0 {
		return "", 0, 0, err
	}
	p := data.Results[0]
	return formatWeatherLocation(p.Name, p.Admin1, p.Country), *p.Latitude, *p.Longitude, nil
}

type departureForecast struct {
	Current struct {
		Time          int64 `json:"time"`
		Interval      int   `json:"interval"`
		Rain, Showers *float64
	} `json:"current"`
	Series struct {
		Time          []int64
		Rain, Showers []*float64
	} `json:"minutely_15"`
}

func (a *OpenMeteoWeatherAdapter) RainNextHour(ctx context.Context, latitude, longitude float64) (bool, error) {
	query := url.Values{
		"latitude": {fmt.Sprintf("%.2f", latitude)}, "longitude": {fmt.Sprintf("%.2f", longitude)},
		"current": {"rain,showers"}, "minutely_15": {"rain,showers"},
		"forecast_minutely_15": {"6"}, "timeformat": {"unixtime"},
	}
	body, err := a.doJSONRequest(ctx, a.ForecastURL, query)
	// Transport errors can include the provider URL (and the checked point).
	if err != nil {
		return false, errors.New("departure forecast unavailable")
	}
	var data departureForecast
	if err := json.Unmarshal(body, &data); err != nil {
		return false, errors.New("invalid departure forecast")
	}
	return data.rainNextHour(time.Now())
}

func (f departureForecast) rainNextHour(now time.Time) (bool, error) {
	const step = 900 // Open-Meteo rain and showers are totals for the preceding quarter-hour.
	invalid := errors.New("departure forecast is incomplete or out of date")
	valid := func(mm *float64) bool { return mm != nil && *mm >= 0 }
	c, s := f.Current, f.Series
	start := now.Truncate(15 * time.Minute).Unix()
	if c.Time != start || c.Interval != step || !valid(c.Rain) || !valid(c.Showers) {
		return false, invalid
	}
	wet := *c.Rain > 0 || *c.Showers > 0
	end := now.Add(time.Hour)
	for i := 1; ; i++ {
		t := start + int64(i)*step
		if i >= len(s.Time) || i >= len(s.Rain) || i >= len(s.Showers) || s.Time[0] != start || s.Time[i] != t || !valid(s.Rain[i]) || !valid(s.Showers[i]) {
			return false, invalid
		}
		wet = wet || *s.Rain[i] > 0 || *s.Showers[i] > 0
		if !time.Unix(t, 0).Before(end) {
			return wet, nil
		}
	}
}
