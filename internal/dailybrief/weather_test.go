package dailybrief

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

type fakeForecaster struct {
	series  ForecastSeries
	err     error
	queries []ForecastQuery
}

func (f *fakeForecaster) Forecast(_ context.Context, q ForecastQuery) (ForecastSeries, error) {
	f.queries = append(f.queries, q)
	return f.series, f.err
}

func mustZone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

func ptr(v float64) *float64 { return &v }

// hourlySeries is 48 hourly samples from local midnight of date, the shape
// Open-Meteo returns for start_date=date, end_date=date+1. wet maps a local
// stamp hour (the END of the hour it covers) to its rain in mm.
func hourlySeries(t *testing.T, loc *time.Location, date string, wet map[int]float64) ForecastSeries {
	t.Helper()
	midnight, err := time.ParseInLocation("2006-01-02", date, loc)
	if err != nil {
		t.Fatal(err)
	}
	var s ForecastSeries
	for k := 0; k < 48; k++ {
		s.HourlyTime = append(s.HourlyTime, midnight.Add(time.Duration(k)*time.Hour).Unix())
		s.HourlyRain = append(s.HourlyRain, ptr(wet[k]))
		s.HourlyShowers = append(s.HourlyShowers, ptr(0))
	}
	return s
}

func at(t *testing.T, loc *time.Location, value string) time.Time {
	t.Helper()
	v, err := time.ParseInLocation("2006-01-02 15:04", value, loc)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// The acceptance demo's ride: Tuesdays 7–8 AM in New York, brief in New York time.
func tuesdayRide() *WeatherConfig {
	return &WeatherConfig{
		WorkspaceID: "hq", Enabled: true, Mode: WeatherModeRoutine,
		Place:       &WeatherPlace{Label: "New York, New York, United States", Latitude: 40.71, Longitude: -74.01, Timezone: "America/New_York", CountryCode: "US"},
		RoutineDays: []string{"tue"}, WindowStart: "07:00", WindowEnd: "08:00", RoutineLabel: "ride",
	}
}

func nyBrief() Config {
	return Config{WorkspaceID: "hq", Timezone: "America/New_York", ScheduleDays: []string{"mon", "tue", "wed", "thu", "fri"},
		ScheduleTime: "08:00", ScheduleEnabled: true, ConfigRevision: 3}
}

const tuesday = "2026-12-08"

func TestWindowRain_CoverageDecidesBetweenDryAndUnknown(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	start, end := at(t, ny, tuesday+" 07:00"), at(t, ny, tuesday+" 08:00")
	cases := []struct {
		name          string
		series        func() ForecastSeries
		from, end     time.Time
		wet, complete bool
	}{
		{"dry window is complete", func() ForecastSeries { return hourlySeries(t, ny, tuesday, nil) }, start, end, false, true},
		// The 08:00 stamp covers 07:00–08:00.
		{"rain inside the window", func() ForecastSeries { return hourlySeries(t, ny, tuesday, map[int]float64{8: 0.4}) }, start, end, true, true},
		{"rain just before and after stays dry", func() ForecastSeries {
			return hourlySeries(t, ny, tuesday, map[int]float64{7: 2, 9: 2})
		}, start, end, false, true},
		{"showers count as rain", func() ForecastSeries {
			s := hourlySeries(t, ny, tuesday, nil)
			s.HourlyShowers[8] = ptr(0.2)
			return s
		}, start, end, true, true},
		{"a missing hour is not dry", func() ForecastSeries {
			s := hourlySeries(t, ny, tuesday, nil)
			s.HourlyTime[8] += 1800
			return s
		}, start, end, false, false},
		{"a null amount is not dry", func() ForecastSeries {
			s := hourlySeries(t, ny, tuesday, nil)
			s.HourlyRain[8] = nil
			return s
		}, start, end, false, false},
		{"a negative amount is not dry", func() ForecastSeries {
			s := hourlySeries(t, ny, tuesday, nil)
			s.HourlyShowers[8] = ptr(-1)
			return s
		}, start, end, false, false},
		{"a short series is not dry", func() ForecastSeries {
			s := hourlySeries(t, ny, tuesday, nil)
			s.HourlyRain = s.HourlyRain[:8]
			return s
		}, start, end, false, false},
		{"last week's series is stale, not dry", func() ForecastSeries { return hourlySeries(t, ny, "2026-12-01", nil) }, start, end, false, false},
		{"7:30–8:15 needs both hours it touches", func() ForecastSeries {
			return hourlySeries(t, ny, tuesday, map[int]float64{9: 0.1})
		}, at(t, ny, tuesday+" 07:30"), at(t, ny, tuesday+" 08:15"), true, true},
		{"an empty window is never complete", func() ForecastSeries { return hourlySeries(t, ny, tuesday, nil) }, end, start, false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			wet, complete := WindowRain(tc.series(), tc.from, tc.end, ny)
			if wet != tc.wet || complete != tc.complete {
				t.Fatalf("WindowRain = wet %v complete %v, want wet %v complete %v", wet, complete, tc.wet, tc.complete)
			}
		})
	}
}

func TestWindowRain_HalfHourZoneAlignsToLocalHours(t *testing.T) {
	kolkata := mustZone(t, "Asia/Kolkata")
	series := hourlySeries(t, kolkata, tuesday, map[int]float64{19: 1})
	wet, complete := WindowRain(series, at(t, kolkata, tuesday+" 18:00"), at(t, kolkata, tuesday+" 19:00"), kolkata)
	if !wet || !complete {
		t.Fatalf("Kolkata 18:00–19:00 = wet %v complete %v", wet, complete)
	}
}

func TestBuildWeatherReport_OffAsksTheProviderNothing(t *testing.T) {
	f := &fakeForecaster{}
	off := tuesdayRide()
	off.Enabled = false
	for name, wc := range map[string]*WeatherConfig{"never set up": nil, "turned off": off, "no town": {Enabled: true, Mode: WeatherModeDaily}} {
		if got := BuildWeatherReport(context.Background(), f, wc, nyBrief(), tuesday, time.Now()); got != nil {
			t.Fatalf("%s: report = %+v, want none", name, got)
		}
	}
	if len(f.queries) != 0 {
		t.Fatalf("weather off asked the provider %d times", len(f.queries))
	}
}

func TestBuildWeatherReport_RoutineOffDayIsSilentAndAsksNothing(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	f := &fakeForecaster{series: hourlySeries(t, ny, "2026-12-09", map[int]float64{8: 3})}
	if got := BuildWeatherReport(context.Background(), f, tuesdayRide(), nyBrief(), "2026-12-09", at(t, ny, "2026-12-09 06:30")); got != nil {
		t.Fatalf("Wednesday report = %+v, want none", got)
	}
	if len(f.queries) != 0 {
		t.Fatal("an off-day asked the provider")
	}
}

// Acceptance demo: a rainy Tuesday brief at 6:30 AM gives the ride-specific
// heads-up, asking the provider for the brief's own zone and day.
func TestBuildWeatherReport_RainyTuesdayRide(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	f := &fakeForecaster{series: hourlySeries(t, ny, tuesday, map[int]float64{8: 1.2})}
	got := BuildWeatherReport(context.Background(), f, tuesdayRide(), nyBrief(), tuesday, at(t, ny, tuesday+" 06:30"))
	if got == nil || got.Status != WeatherStatusRain {
		t.Fatalf("report = %+v", got)
	}
	if want := "Rain is forecast during your ride on Tuesday (7:00–8:00 AM) in New York."; got.Line != want {
		t.Fatalf("line = %q, want %q", got.Line, want)
	}
	if len(f.queries) != 1 {
		t.Fatalf("queries = %d", len(f.queries))
	}
	q := f.queries[0]
	if q.Timezone != "America/New_York" || q.StartDate != tuesday || q.EndDate != "2026-12-09" || !q.Hourly || q.Daily ||
		q.Latitude != 40.71 || q.Longitude != -74.01 {
		t.Fatalf("query = %+v", q)
	}
}

func TestBuildWeatherReport_DryTuesdayHasNoLine(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	f := &fakeForecaster{series: hourlySeries(t, ny, tuesday, map[int]float64{6: 2, 10: 2})}
	got := BuildWeatherReport(context.Background(), f, tuesdayRide(), nyBrief(), tuesday, at(t, ny, tuesday+" 06:30"))
	if got == nil || got.Status != WeatherStatusDry || got.Line != "" {
		t.Fatalf("report = %+v, want a dry status with no line", got)
	}
}

func TestBuildWeatherReport_UnavailableNeverReadsAsNoRain(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	broken := hourlySeries(t, ny, tuesday, nil)
	broken.HourlyRain[8] = nil
	for name, f := range map[string]WeatherForecaster{
		"provider error":    &fakeForecaster{err: errors.New("forecast unavailable")},
		"incomplete hours":  &fakeForecaster{series: broken},
		"stale series":      &fakeForecaster{series: hourlySeries(t, ny, "2026-12-01", nil)},
		"no provider wired": nil,
	} {
		got := BuildWeatherReport(context.Background(), f, tuesdayRide(), nyBrief(), tuesday, at(t, ny, tuesday+" 06:30"))
		if got == nil || got.Status != WeatherStatusUnavailable {
			t.Fatalf("%s: report = %+v", name, got)
		}
		want := "The forecast for your ride on Tuesday (7:00–8:00 AM) in New York couldn't be checked, so this brief can't say whether it will rain."
		if got.Line != want {
			t.Fatalf("%s: line = %q", name, got.Line)
		}
		lower := strings.ToLower(got.Line)
		for _, wrong := range []string{"no rain", "dry", "won't rain", "will not rain"} {
			if strings.Contains(lower, wrong) {
				t.Fatalf("%s: unavailable line reads as %q", name, wrong)
			}
		}
	}
}

func TestBuildWeatherReport_WindowAlreadyEndedIsNamedAndNotChecked(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	f := &fakeForecaster{}
	got := BuildWeatherReport(context.Background(), f, tuesdayRide(), nyBrief(), tuesday, at(t, ny, tuesday+" 08:00"))
	if got == nil || got.Status != WeatherStatusWindowPassed {
		t.Fatalf("report = %+v", got)
	}
	if want := "Your ride on Tuesday (7:00–8:00 AM) had ended before this brief was prepared, so rain wasn't checked."; got.Line != want {
		t.Fatalf("line = %q", got.Line)
	}
	if len(f.queries) != 0 {
		t.Fatal("a window that had ended asked the provider")
	}
}

func TestBuildWeatherReport_StartedWindowChecksWhatRemains(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	ride := tuesdayRide()
	ride.WindowEnd = "09:00"
	f := &fakeForecaster{series: hourlySeries(t, ny, tuesday, map[int]float64{8: 4})}
	// At 8:10 the 7–8 hour is behind the rider; only 8–9 (stamp 09:00) remains.
	got := BuildWeatherReport(context.Background(), f, ride, nyBrief(), tuesday, at(t, ny, tuesday+" 08:10"))
	if got == nil || got.Status != WeatherStatusDry {
		t.Fatalf("report = %+v, want dry for the remaining hour", got)
	}
}

func dailySeries(t *testing.T, loc *time.Location, date string, maxC, minC, chance *float64, condition string) ForecastSeries {
	t.Helper()
	midnight, err := time.ParseInLocation("2006-01-02", date, loc)
	if err != nil {
		t.Fatal(err)
	}
	return ForecastSeries{
		DailyTime: []int64{midnight.Unix()}, DailyCondition: []string{condition},
		DailyMaxC: []*float64{maxC}, DailyMinC: []*float64{minC}, DailyPrecipPercent: []*float64{chance},
	}
}

func dailyIn(label, country string) *WeatherConfig {
	return &WeatherConfig{WorkspaceID: "hq", Enabled: true, Mode: WeatherModeDaily,
		Place: &WeatherPlace{Label: label, Latitude: 1, Longitude: 2, CountryCode: country}}
}

func TestBuildWeatherReport_DailyForecast(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	f := &fakeForecaster{series: dailySeries(t, ny, tuesday, ptr(18.3), ptr(8.9), ptr(80), "Rain showers")}
	got := BuildWeatherReport(context.Background(), f, dailyIn("New York, New York, United States", "US"), nyBrief(), tuesday, at(t, ny, tuesday+" 06:30"))
	if got == nil || got.Status != WeatherStatusForecast {
		t.Fatalf("report = %+v", got)
	}
	if want := "Tuesday's forecast for New York: rain showers, high 65°F, low 48°F, 80% chance of precipitation."; got.Line != want {
		t.Fatalf("line = %q, want %q", got.Line, want)
	}
	if q := f.queries[0]; !q.Daily || q.Hourly || q.StartDate != tuesday || q.EndDate != tuesday || q.Timezone != "America/New_York" {
		t.Fatalf("query = %+v", q)
	}

	london := Config{WorkspaceID: "hq", Timezone: "Europe/London"}
	lon := mustZone(t, "Europe/London")
	f = &fakeForecaster{series: dailySeries(t, lon, tuesday, ptr(11.6), ptr(4.2), nil, "Overcast")}
	got = BuildWeatherReport(context.Background(), f, dailyIn("London, England, United Kingdom", "GB"), london, tuesday, time.Now())
	if want := "Tuesday's forecast for London: overcast, high 12°C, low 4°C."; got == nil || got.Line != want {
		t.Fatalf("London report = %+v, want line %q", got, want)
	}
}

func TestBuildWeatherReport_DailyIncompleteIsUnavailable(t *testing.T) {
	ny := mustZone(t, "America/New_York")
	for name, series := range map[string]ForecastSeries{
		"missing high":   dailySeries(t, ny, tuesday, nil, ptr(8), ptr(10), "Overcast"),
		"missing code":   dailySeries(t, ny, tuesday, ptr(10), ptr(8), ptr(10), ""),
		"another day":    dailySeries(t, ny, "2026-12-07", ptr(10), ptr(8), ptr(10), "Overcast"),
		"empty response": {},
	} {
		got := BuildWeatherReport(context.Background(), &fakeForecaster{series: series}, dailyIn("New York, New York, United States", "US"), nyBrief(), tuesday, time.Now())
		if got == nil || got.Status != WeatherStatusUnavailable {
			t.Fatalf("%s: report = %+v", name, got)
		}
		if want := "Tuesday's forecast for New York couldn't be checked, so this brief can't say what the weather will be."; got.Line != want {
			t.Fatalf("%s: line = %q", name, got.Line)
		}
	}
}

func TestNormalizeWeatherChoice(t *testing.T) {
	place := &WeatherPlace{Label: " New York, New York, United States ", Latitude: 40.7, Longitude: -74, Timezone: "Not/AZone", CountryCode: "us"}
	daily, err := NormalizeWeatherChoice(WeatherConfig{WorkspaceID: "hq", Mode: WeatherModeDaily, Place: place})
	if err != nil {
		t.Fatal(err)
	}
	if !daily.Enabled || daily.Place.Label != "New York, New York, United States" || daily.Place.Timezone != "" || daily.Place.CountryCode != "US" {
		t.Fatalf("daily = %+v place %+v", daily, daily.Place)
	}
	routine, err := NormalizeWeatherChoice(WeatherConfig{WorkspaceID: "hq", Mode: WeatherModeRoutine, Place: place,
		RoutineDays: []string{"thu", "tue", "TUE"}, WindowStart: "07:00", WindowEnd: "08:00", RoutineLabel: " ride "})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(routine.RoutineDays, ",") != "tue,thu" || routine.RoutineLabel != "ride" {
		t.Fatalf("routine = %+v", routine)
	}

	bad := map[string]WeatherConfig{
		"no workspace":   {Mode: WeatherModeDaily, Place: place},
		"no town":        {WorkspaceID: "hq", Mode: WeatherModeDaily},
		"no mode":        {WorkspaceID: "hq", Place: place},
		"bad latitude":   {WorkspaceID: "hq", Mode: WeatherModeDaily, Place: &WeatherPlace{Label: "X", Latitude: 91}},
		"no days":        {WorkspaceID: "hq", Mode: WeatherModeRoutine, Place: place, WindowStart: "07:00", WindowEnd: "08:00"},
		"unknown day":    {WorkspaceID: "hq", Mode: WeatherModeRoutine, Place: place, RoutineDays: []string{"tue", "someday"}, WindowStart: "07:00", WindowEnd: "08:00"},
		"backwards":      {WorkspaceID: "hq", Mode: WeatherModeRoutine, Place: place, RoutineDays: []string{"tue"}, WindowStart: "08:00", WindowEnd: "07:00"},
		"bad time":       {WorkspaceID: "hq", Mode: WeatherModeRoutine, Place: place, RoutineDays: []string{"tue"}, WindowStart: "7am", WindowEnd: "08:00"},
		"long label":     {WorkspaceID: "hq", Mode: WeatherModeRoutine, Place: place, RoutineDays: []string{"tue"}, WindowStart: "07:00", WindowEnd: "08:00", RoutineLabel: strings.Repeat("r", 41)},
		"control in tag": {WorkspaceID: "hq", Mode: WeatherModeRoutine, Place: place, RoutineDays: []string{"tue"}, WindowStart: "07:00", WindowEnd: "08:00", RoutineLabel: "ri\nde"},
	}
	for name, in := range bad {
		if _, err := NormalizeWeatherChoice(in); err == nil {
			t.Fatalf("%s: accepted %+v", name, in)
		}
	}
}

// Acceptance demo: an 8:00 AM brief and a 7–8 AM Tuesday ride. The preview
// says the brief would arrive too late, offers 6:30 separately, and says what
// keeping the schedule means.
func TestPreviewWeather_TooLateBriefOffersSixThirty(t *testing.T) {
	ride, _ := NormalizeWeatherChoice(*tuesdayRide())
	p := PreviewWeather(nyBrief(), ride)
	if want := "On Tuesdays, your Daily Brief will tell you if rain is forecast in New York during your ride (7:00–8:00 AM)."; p.Summary != want {
		t.Fatalf("summary = %q", p.Summary)
	}
	if p.Timezone != "America/New_York" || p.Notes[0] != "Times are in America/New_York, your Daily Brief's time zone." {
		t.Fatalf("time zone = %q notes = %q", p.Timezone, p.Notes)
	}
	if len(p.Notes) != 2 {
		t.Fatalf("a town in the brief's own zone needs no zone warning: %q", p.Notes)
	}
	if len(p.Mismatches) != 1 || p.Mismatches[0].Kind != "too_late" ||
		p.Mismatches[0].Text != "Your brief arrives at 8:00 AM, after your ride starts at 7:00 AM, so the heads-up would come too late." {
		t.Fatalf("mismatches = %+v", p.Mismatches)
	}
	want := ScheduleProposal{ScheduleTime: "06:30", ConfigRevision: 3,
		Text: "Move the brief to 6:30 AM. The new time applies to every day your brief runs."}
	if p.Proposal == nil || p.Proposal.ScheduleTime != want.ScheduleTime || p.Proposal.ConfigRevision != want.ConfigRevision ||
		p.Proposal.Text != want.Text || p.Proposal.EnableSchedule || len(p.Proposal.AddDays) != 0 {
		t.Fatalf("proposal = %+v", p.Proposal)
	}
	if p.Keep != "Your brief stays at 8:00 AM." {
		t.Fatalf("keep = %q", p.Keep)
	}
}

func TestPreviewWeather_ScheduleMismatches(t *testing.T) {
	ride, _ := NormalizeWeatherChoice(*tuesdayRide())

	early := nyBrief()
	early.ScheduleTime = "06:30"
	if p := PreviewWeather(early, ride); len(p.Mismatches) != 0 || p.Proposal != nil {
		t.Fatalf("a 6:30 brief before a 7:00 ride: %+v", p)
	}

	close := nyBrief()
	close.ScheduleTime = "06:50"
	p := PreviewWeather(close, ride)
	if len(p.Mismatches) != 1 || !strings.Contains(p.Mismatches[0].Text, "less than 15 minutes before your ride starts at 7:00 AM") ||
		p.Proposal == nil || p.Proposal.ScheduleTime != "06:30" {
		t.Fatalf("6:50 brief: %+v %+v", p.Mismatches, p.Proposal)
	}

	saturday := ride
	saturday.RoutineDays = []string{"sat", "tue"}
	saturday.WindowStart, saturday.WindowEnd = "09:00", "10:00"
	off := nyBrief()
	off.ScheduleEnabled = false
	off.ScheduleTime = "06:00"
	p = PreviewWeather(off, saturday)
	kinds := []string{}
	for _, m := range p.Mismatches {
		kinds = append(kinds, m.Kind)
	}
	if strings.Join(kinds, ",") != "schedule_off,day_skipped" || p.Mismatches[1].Text != "Your brief doesn't run on Saturday." {
		t.Fatalf("mismatches = %+v", p.Mismatches)
	}
	if p.Proposal == nil || !p.Proposal.EnableSchedule || strings.Join(p.Proposal.AddDays, ",") != "sat" || p.Proposal.ScheduleTime != "" ||
		p.Proposal.Text != "Turn your brief's schedule on and run the brief on Saturday too." {
		t.Fatalf("proposal = %+v", p.Proposal)
	}
	if p.Keep != "Your brief stays unscheduled." {
		t.Fatalf("keep = %q", p.Keep)
	}

	midnight := ride
	midnight.WindowStart, midnight.WindowEnd = "00:10", "01:00"
	p = PreviewWeather(nyBrief(), midnight)
	if len(p.Mismatches) != 1 || p.Proposal != nil {
		t.Fatalf("a window no brief can precede is named without an impossible proposal: %+v", p)
	}
}

func TestPreviewWeather_NamesATownInAnotherZone(t *testing.T) {
	ride, _ := NormalizeWeatherChoice(*tuesdayRide())
	utc := nyBrief()
	utc.Timezone = "UTC"
	p := PreviewWeather(utc, ride)
	if p.Notes[0] != "Times are in UTC, your Daily Brief's time zone." ||
		p.Notes[len(p.Notes)-1] != "New York is in America/New_York. If you meant New York time, change the time zone in Daily Brief settings first." {
		t.Fatalf("notes = %q", p.Notes)
	}
}

func TestPreviewWeather_DailyForecastNeedsNoSchedule(t *testing.T) {
	daily, _ := NormalizeWeatherChoice(*dailyIn("New York, New York, United States", "US"))
	off := nyBrief()
	off.ScheduleEnabled = false
	p := PreviewWeather(off, daily)
	if p.Summary != "Each brief will include that day's forecast for New York, New York, United States." || len(p.Mismatches) != 0 || p.Proposal != nil {
		t.Fatalf("preview = %+v", p)
	}
}

func TestApplyScheduleProposal_ChangesOnlyWhatItNames(t *testing.T) {
	cfg := nyBrief()
	cfg.NotifyOnReady = true
	cfg.Scope = ScopeSelected
	cfg.SelectedWorkspaceIDs = []string{"a"}
	got := ApplyScheduleProposal(cfg, ScheduleProposal{AddDays: []string{"sun", "sat"}, ScheduleTime: "06:30"})
	if strings.Join(got.ScheduleDays, ",") != "mon,tue,wed,thu,fri,sat,sun" || got.ScheduleTime != "06:30" || !got.ScheduleEnabled {
		t.Fatalf("schedule = %+v", got)
	}
	if !got.NotifyOnReady || got.Scope != ScopeSelected || got.SelectedWorkspaceIDs[0] != "a" || got.Timezone != cfg.Timezone {
		t.Fatalf("unrelated settings changed: %+v", got)
	}
}

func TestFormatWindow(t *testing.T) {
	for in, want := range map[[2]string]string{
		{"07:00", "08:00"}: "7:00–8:00 AM",
		{"11:30", "12:30"}: "11:30 AM–12:30 PM",
		{"17:45", "19:00"}: "5:45–7:00 PM",
	} {
		if got := FormatWindow(in[0], in[1]); got != want {
			t.Fatalf("FormatWindow(%v) = %q, want %q", in, got, want)
		}
	}
}
