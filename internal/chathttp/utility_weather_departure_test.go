package chathttp

import (
	"encoding/json"
	"testing"
	"time"
)

func TestDepartureWindow(t *testing.T) {
	const start = 1796013000
	// An actual Open-Meteo response shape, with changed amounts for boundary cases.
	const dry = `{"current":{"time":1796013000,"interval":900,"rain":0,"showers":0},"minutely_15":{"time":[1796013000,1796013900,1796014800,1796015700,1796016600,1796017500],"rain":[0,0,0,0,0,0],"showers":[0,0,0,0,0,0]}}`
	mm := func(v float64) *float64 { return &v }
	for _, tc := range []struct {
		name         string
		offset       time.Duration
		edit         func(*departureForecast)
		wet, invalid bool
	}{
		{"dry", time.Minute, nil, false, false},
		{"current rain", 0, func(f *departureForecast) { f.Current.Rain = mm(.1) }, true, false},
		{"future showers", time.Minute, func(f *departureForecast) { f.Series.Showers[2] = mm(.1) }, true, false},
		{"partially overlapping final bucket", time.Nanosecond, func(f *departureForecast) { f.Series.Rain[5] = mm(.1) }, true, false},
		{"outside horizon", 0, func(f *departureForecast) { f.Series.Rain[5] = mm(.1) }, false, false},
		{"stale", 15 * time.Minute, nil, false, true}, {"future", -time.Second, nil, false, true},
		{"wrong interval", 0, func(f *departureForecast) { f.Current.Interval = 3600 }, false, true},
		{"missing current", 0, func(f *departureForecast) { f.Current.Showers = nil }, false, true},
		{"incomplete horizon", time.Minute, func(f *departureForecast) { f.Series.Rain = f.Series.Rain[:5] }, false, true},
		{"gap", 0, func(f *departureForecast) { f.Series.Time[2] += 900 }, false, true},
		{"null", 0, func(f *departureForecast) { f.Series.Showers[1] = nil }, false, true},
		{"negative", 0, func(f *departureForecast) { f.Series.Rain[1] = mm(-.1) }, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var f departureForecast
			if err := json.Unmarshal([]byte(dry), &f); err != nil {
				t.Fatal(err)
			}
			if tc.edit != nil {
				tc.edit(&f)
			}
			wet, err := f.rainNextHour(time.Unix(start, 0).Add(tc.offset))
			if (err != nil) != tc.invalid || wet != tc.wet {
				t.Fatalf("wet=%v, err=%v", wet, err)
			}
		})
	}
}
