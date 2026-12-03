package chathttp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
)

func TestBriefForecastAsksForTheBriefsZoneAndDay(t *testing.T) {
	var got string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.URL.RawQuery
		// The shape Open-Meteo returns, trimmed.
		_, _ = w.Write([]byte(`{"hourly":{"time":[1796274000,1796277600],"rain":[0.0,null],"showers":[0.2,0.0]},
			"daily":{"time":[1796274000],"weather_code":[61],"temperature_2m_max":[7.1],"temperature_2m_min":[null],"precipitation_probability_max":[80]}}`))
	}))
	defer server.Close()
	adapter := NewOpenMeteoWeatherAdapter(server.Client())
	adapter.ForecastURL = server.URL

	series, err := adapter.Forecast(context.Background(), dailybrief.ForecastQuery{
		Latitude: 40.714271, Longitude: -74.005966, Timezone: "America/New_York",
		StartDate: "2026-12-08", EndDate: "2026-12-09", Hourly: true, Daily: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"latitude=40.71", "longitude=-74.01", "timezone=America%2FNew_York", "start_date=2026-12-08",
		"end_date=2026-12-09", "timeformat=unixtime", "hourly=rain%2Cshowers", "daily=weather_code%2Ctemperature_2m_max"} {
		if !strings.Contains(got, want) {
			t.Fatalf("query %q lacks %q", got, want)
		}
	}
	if len(series.HourlyTime) != 2 || series.HourlyRain[1] != nil || *series.HourlyShowers[0] != 0.2 {
		t.Fatalf("hourly = %+v", series)
	}
	if series.DailyCondition[0] != "Rain" || *series.DailyMaxC[0] != 7.1 || series.DailyMinC[0] != nil || *series.DailyPrecipPercent[0] != 80 {
		t.Fatalf("daily = %+v", series)
	}
}

func TestBriefForecastFailureNamesNoPoint(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "upstream", http.StatusBadGateway)
	}))
	defer server.Close()
	adapter := NewOpenMeteoWeatherAdapter(server.Client())
	adapter.ForecastURL = server.URL
	_, err := adapter.Forecast(context.Background(), dailybrief.ForecastQuery{Latitude: 40.71, Longitude: -74.01, Timezone: "UTC", StartDate: "2026-12-08", EndDate: "2026-12-08", Daily: true})
	if err == nil || strings.Contains(err.Error(), "40.71") || strings.Contains(err.Error(), server.URL) {
		t.Fatalf("err = %v", err)
	}
}

func TestLookupPlaceCarriesZoneAndCountry(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("name") == "Nowhereville" {
			_, _ = w.Write([]byte(`{}`))
			return
		}
		_, _ = w.Write([]byte(`{"results":[{"name":"New York","latitude":40.71427,"longitude":-74.00597,"country_code":"US",
			"timezone":"America/New_York","admin1":"New York","country":"United States"}]}`))
	}))
	defer server.Close()
	adapter := NewOpenMeteoWeatherAdapter(server.Client())
	adapter.GeocodingURL = server.URL
	place, err := adapter.LookupPlace(context.Background(), "new york")
	if err != nil {
		t.Fatal(err)
	}
	want := dailybrief.WeatherPlace{Label: "New York, United States", Latitude: 40.71427, Longitude: -74.00597, Timezone: "America/New_York", CountryCode: "US"}
	if place != want {
		t.Fatalf("place = %+v", place)
	}
	if none, err := adapter.LookupPlace(context.Background(), "Nowhereville"); err != nil || none.Label != "" {
		t.Fatalf("no match = %+v, %v", none, err)
	}
}
