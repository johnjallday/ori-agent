package dailybrief

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/johnjallday/ori-agent/internal/logger"
)

// Weather in the Daily Brief is one HQ brief's own choice: a daily forecast
// for a town, or a rain heads-up for a time the user is outside. It is off
// until the user adds it. The town belongs to this brief only; it is never the
// user's "home", never read from the device, and never exported with the
// workspace (the choice lives in an installation-local table).

// WeatherMode is what the brief says about the weather.
type WeatherMode string

const (
	// WeatherModeDaily adds the day's forecast for the town.
	WeatherModeDaily WeatherMode = "daily"
	// WeatherModeRoutine reports rain during one time window on chosen days,
	// and stays quiet when that window is dry.
	WeatherModeRoutine WeatherMode = "routine"
)

var (
	// ErrWeatherUnavailable means no weather provider is configured or the
	// weather store is not wired.
	ErrWeatherUnavailable = errors.New("dailybrief: weather is unavailable")
	// ErrInvalidWeather is returned for a weather choice that cannot be saved.
	ErrInvalidWeather = errors.New("dailybrief: invalid weather choice")
	// ErrConfigChanged refuses a schedule change proposed against brief
	// settings that have changed since.
	ErrConfigChanged = errors.New("dailybrief: brief settings changed since the preview")
)

const (
	maxPlaceLabelRunes   = 200
	maxRoutineLabelRunes = 40
	defaultRoutineLabel  = "time outside"
	// briefLeadTime is how early the scheduled brief must be before the window
	// starts: the scheduler polls every 5 minutes and a model-backed brief can
	// take about 2 more.
	briefLeadTime = 15 * time.Minute
	// proposedLeadTime is how far before the window a proposed brief time is.
	proposedLeadTime = 30 * time.Minute
)

// WeatherPlace is the confirmed match for the town the user typed.
type WeatherPlace struct {
	Label     string  `json:"label"`
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
	// Timezone is the place's own IANA zone as the geocoder reports it. It is
	// shown when it differs from the brief's zone; routine times are always
	// in the brief's zone.
	Timezone string `json:"timezone,omitempty"`
	// CountryCode picks the temperature unit of a daily forecast.
	CountryCode string `json:"country_code,omitempty"`
}

// WeatherConfig is the stored weather choice for one HQ brief.
type WeatherConfig struct {
	WorkspaceID  string        `json:"workspace_id"`
	Enabled      bool          `json:"enabled"`
	Mode         WeatherMode   `json:"mode,omitempty"`
	Place        *WeatherPlace `json:"place,omitempty"`
	RoutineDays  []string      `json:"routine_days,omitempty"`
	WindowStart  string        `json:"window_start,omitempty"`
	WindowEnd    string        `json:"window_end,omitempty"`
	RoutineLabel string        `json:"routine_label,omitempty"`
	// InvitationDismissed records "Not now" on the first-visit guide's
	// invitation, so it is not offered again. Daily Brief settings still are.
	InvitationDismissed bool      `json:"invitation_dismissed"`
	UpdatedAt           time.Time `json:"updated_at,omitzero"`
}

// WeatherStore persists one weather choice per HQ workspace.
type WeatherStore interface {
	// GetWeather returns the stored choice, or a disabled one when none exists.
	GetWeather(ctx context.Context, workspaceID string) (*WeatherConfig, error)
	UpsertWeather(ctx context.Context, wc *WeatherConfig) error
}

// NormalizeWeatherChoice validates a choice the user is adding to the brief.
// The result is enabled; RoutineDays is in week order.
func NormalizeWeatherChoice(in WeatherConfig) (WeatherConfig, error) {
	out := WeatherConfig{
		WorkspaceID:         strings.TrimSpace(in.WorkspaceID),
		Enabled:             true,
		Mode:                in.Mode,
		InvitationDismissed: in.InvitationDismissed,
	}
	if out.WorkspaceID == "" {
		return WeatherConfig{}, ErrWorkspaceIDRequired
	}
	place, err := normalizePlace(in.Place)
	if err != nil {
		return WeatherConfig{}, err
	}
	out.Place = place
	switch in.Mode {
	case WeatherModeDaily:
		return out, nil
	case WeatherModeRoutine:
	default:
		return WeatherConfig{}, fmt.Errorf("%w: choose a daily forecast or rain during a time window", ErrInvalidWeather)
	}
	out.RoutineDays = weekOrder(in.RoutineDays)
	if len(out.RoutineDays) == 0 || len(out.RoutineDays) != countValidDays(in.RoutineDays) {
		return WeatherConfig{}, fmt.Errorf("%w: choose at least one day", ErrInvalidWeather)
	}
	start, errStart := time.Parse("15:04", strings.TrimSpace(in.WindowStart))
	end, errEnd := time.Parse("15:04", strings.TrimSpace(in.WindowEnd))
	if errStart != nil || errEnd != nil {
		return WeatherConfig{}, fmt.Errorf("%w: times must be HH:MM", ErrInvalidWeather)
	}
	if !end.After(start) {
		return WeatherConfig{}, fmt.Errorf("%w: the window must end after it starts, on the same day", ErrInvalidWeather)
	}
	out.WindowStart, out.WindowEnd = start.Format("15:04"), end.Format("15:04")
	label := strings.TrimSpace(in.RoutineLabel)
	if utf8.RuneCountInString(label) > maxRoutineLabelRunes || hasControl(label) {
		return WeatherConfig{}, fmt.Errorf("%w: keep the name short", ErrInvalidWeather)
	}
	out.RoutineLabel = label
	return out, nil
}

func normalizePlace(in *WeatherPlace) (*WeatherPlace, error) {
	if in == nil {
		return nil, fmt.Errorf("%w: confirm a town first", ErrInvalidWeather)
	}
	label := strings.TrimSpace(in.Label)
	if label == "" || utf8.RuneCountInString(label) > maxPlaceLabelRunes || hasControl(label) {
		return nil, fmt.Errorf("%w: confirm a town first", ErrInvalidWeather)
	}
	lat, lon := in.Latitude, in.Longitude
	if math.IsNaN(lat) || math.IsNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
		return nil, fmt.Errorf("%w: the town's location is not valid", ErrInvalidWeather)
	}
	out := &WeatherPlace{Label: label, Latitude: lat, Longitude: lon}
	if tz := strings.TrimSpace(in.Timezone); tz != "" && len(tz) <= 64 {
		if _, err := time.LoadLocation(tz); err == nil {
			out.Timezone = tz
		}
	}
	if cc := strings.ToUpper(strings.TrimSpace(in.CountryCode)); len(cc) == 2 && cc[0] >= 'A' && cc[0] <= 'Z' && cc[1] >= 'A' && cc[1] <= 'Z' {
		out.CountryCode = cc
	}
	return out, nil
}

func hasControl(s string) bool {
	return strings.IndexFunc(s, unicode.IsControl) >= 0
}

var weekDayCodes = []string{"mon", "tue", "wed", "thu", "fri", "sat", "sun"}

// weekOrder returns the valid day codes in days, deduplicated, Monday first.
func weekOrder(days []string) []string {
	want := map[string]bool{}
	for _, d := range days {
		want[strings.ToLower(strings.TrimSpace(d))] = true
	}
	out := []string{}
	for _, d := range weekDayCodes {
		if want[d] {
			out = append(out, d)
		}
	}
	return out
}

func countValidDays(days []string) int {
	seen := map[string]bool{}
	for _, d := range days {
		d = strings.ToLower(strings.TrimSpace(d))
		if validDays[d] {
			seen[d] = true
		} else {
			return -1
		}
	}
	return len(seen)
}

// ---- Forecast provider contract ----

// ForecastQuery asks for one place's forecast over local dates in Timezone.
type ForecastQuery struct {
	Latitude, Longitude float64
	// Timezone is the IANA zone the provider aligns days and hours to.
	Timezone string
	// StartDate and EndDate are inclusive "YYYY-MM-DD" local dates.
	StartDate, EndDate string
	Hourly             bool // hourly rain and showers
	Daily              bool // daily condition, temperatures and precipitation chance
}

// ForecastSeries is what a provider returned, unvalidated. Times are Unix
// seconds. Hourly amounts (mm) are totals for the hour before their stamp.
// Daily stamps are local midnight. A nil value is a missing value.
type ForecastSeries struct {
	HourlyTime    []int64
	HourlyRain    []*float64
	HourlyShowers []*float64

	DailyTime          []int64
	DailyCondition     []string // empty when the provider gave no code
	DailyMaxC          []*float64
	DailyMinC          []*float64
	DailyPrecipPercent []*float64
}

// WeatherForecaster is the weather provider the brief asks.
type WeatherForecaster interface {
	Forecast(ctx context.Context, q ForecastQuery) (ForecastSeries, error)
}

// ---- What the brief says ----

// WeatherStatus is the outcome of one brief's weather check.
type WeatherStatus string

const (
	WeatherStatusForecast     WeatherStatus = "forecast"      // daily: the day's forecast
	WeatherStatusRain         WeatherStatus = "rain"          // routine: rain in the window
	WeatherStatusDry          WeatherStatus = "dry"           // routine: the whole window is covered and dry
	WeatherStatusUnavailable  WeatherStatus = "unavailable"   // missing, incomplete or out-of-date forecast
	WeatherStatusWindowPassed WeatherStatus = "window_passed" // routine: the window had ended before the brief
)

// BriefWeather is the host-written weather part of a brief. It is never
// produced or edited by the model. Line is empty when there is nothing to say
// (a dry window).
type BriefWeather struct {
	Mode   WeatherMode   `json:"mode"`
	Status WeatherStatus `json:"status"`
	Place  string        `json:"place"`
	// Day is the weekday of the brief's date, named in Line so an earlier
	// brief can never be read as today's forecast.
	Day  string `json:"day"`
	Line string `json:"line,omitempty"`

	Condition           string `json:"condition,omitempty"`
	High                *int   `json:"high,omitempty"`
	Low                 *int   `json:"low,omitempty"`
	Unit                string `json:"unit,omitempty"`
	PrecipitationChance *int   `json:"precipitation_chance,omitempty"`

	RoutineLabel string `json:"routine_label,omitempty"`
	WindowStart  string `json:"window_start,omitempty"`
	WindowEnd    string `json:"window_end,omitempty"`
	Timezone     string `json:"timezone,omitempty"`
}

// BuildWeatherReport checks the forecast for one brief. It returns nil, and
// asks the provider nothing, when weather is off or the routine does not run
// on the brief's day. A forecast that is missing, incomplete or for another
// day is reported as unavailable, never as dry.
func BuildWeatherReport(ctx context.Context, forecaster WeatherForecaster, wc *WeatherConfig, cfg Config, localDate string, now time.Time) *BriefWeather {
	if wc == nil || !wc.Enabled || wc.Place == nil {
		return nil
	}
	loc, err := ResolveTimezone(cfg.Timezone)
	if err != nil {
		return nil
	}
	day, err := time.ParseInLocation("2006-01-02", localDate, loc)
	if err != nil {
		return nil
	}
	report := &BriefWeather{
		Mode:     wc.Mode,
		Place:    wc.Place.Label,
		Day:      day.Weekday().String(),
		Timezone: loc.String(),
	}
	switch wc.Mode {
	case WeatherModeDaily:
		report.Unit = temperatureUnit(wc.Place.CountryCode)
		report.Status = WeatherStatusUnavailable
		if forecaster != nil {
			series, err := forecaster.Forecast(ctx, ForecastQuery{
				Latitude: wc.Place.Latitude, Longitude: wc.Place.Longitude, Timezone: loc.String(),
				StartDate: localDate, EndDate: localDate, Daily: true,
			})
			if err == nil {
				fillDailyForecast(report, series, day)
			}
		}
	case WeatherModeRoutine:
		if !containsDay(wc.RoutineDays, day.Weekday()) {
			return nil
		}
		report.RoutineLabel = wc.RoutineLabel
		report.WindowStart, report.WindowEnd = wc.WindowStart, wc.WindowEnd
		start, end, ok := windowInstants(day, wc.WindowStart, wc.WindowEnd)
		if !ok {
			return nil
		}
		switch {
		case !now.Before(end):
			report.Status = WeatherStatusWindowPassed
		case forecaster == nil:
			report.Status = WeatherStatusUnavailable
		default:
			series, err := forecaster.Forecast(ctx, ForecastQuery{
				Latitude: wc.Place.Latitude, Longitude: wc.Place.Longitude, Timezone: loc.String(),
				StartDate: localDate, EndDate: day.AddDate(0, 0, 1).Format("2006-01-02"), Hourly: true,
			})
			from := start
			if now.After(start) {
				from = now
			}
			report.Status = WeatherStatusUnavailable
			if err == nil {
				if wet, complete := WindowRain(series, from, end, loc); complete && wet {
					report.Status = WeatherStatusRain
				} else if complete {
					report.Status = WeatherStatusDry
				}
			}
		}
	default:
		return nil
	}
	report.Line = weatherLine(report)
	// Bounded and place-free: shows whether a brief asked about the weather.
	logger.Info("dailybrief: weather checked", logger.Fields{
		"workspace_id": cfg.WorkspaceID, "mode": string(report.Mode), "status": string(report.Status),
	})
	return report
}

// WindowRain reports whether any hour overlapping [from, end) has rain, and
// whether the series covers every one of those hours. Each local hour H
// needs a sample stamped exactly H+1h (amounts are for the hour before the
// stamp) with non-negative rain and showers. A gap, a misaligned stamp, or a
// series for another day leaves complete false.
func WindowRain(series ForecastSeries, from, end time.Time, loc *time.Location) (wet, complete bool) {
	if !from.Before(end) || loc == nil {
		return false, false
	}
	index := make(map[int64]int, len(series.HourlyTime))
	for i, stamp := range series.HourlyTime {
		if _, dup := index[stamp]; !dup {
			index[stamp] = i
		}
	}
	valid := func(values []*float64, i int) (float64, bool) {
		if i >= len(values) || values[i] == nil || *values[i] < 0 || math.IsNaN(*values[i]) {
			return 0, false
		}
		return *values[i], true
	}
	local := from.In(loc)
	hour := local.Add(-time.Duration(local.Minute())*time.Minute - time.Duration(local.Second())*time.Second -
		time.Duration(local.Nanosecond()))
	for steps := 0; hour.Before(end); steps++ {
		if steps > 26 {
			return false, false
		}
		i, ok := index[hour.Add(time.Hour).Unix()]
		if !ok {
			return false, false
		}
		rain, okRain := valid(series.HourlyRain, i)
		showers, okShowers := valid(series.HourlyShowers, i)
		if !okRain || !okShowers {
			return false, false
		}
		wet = wet || rain > 0 || showers > 0
		hour = hour.Add(time.Hour)
	}
	return wet, true
}

func fillDailyForecast(report *BriefWeather, series ForecastSeries, day time.Time) {
	midnight := day.Unix()
	for i, stamp := range series.DailyTime {
		if stamp != midnight {
			continue
		}
		maxC, minC := valueAt(series.DailyMaxC, i), valueAt(series.DailyMinC, i)
		condition := ""
		if i < len(series.DailyCondition) {
			condition = strings.TrimSpace(series.DailyCondition[i])
		}
		if maxC == nil || minC == nil || condition == "" {
			return
		}
		high, low := toUnit(*maxC, report.Unit), toUnit(*minC, report.Unit)
		report.Condition, report.High, report.Low = condition, &high, &low
		if chance := valueAt(series.DailyPrecipPercent, i); chance != nil && *chance >= 0 && *chance <= 100 {
			percent := int(math.Round(*chance))
			report.PrecipitationChance = &percent
		}
		report.Status = WeatherStatusForecast
		return
	}
}

func valueAt(values []*float64, i int) *float64 {
	if i >= len(values) || values[i] == nil || math.IsNaN(*values[i]) || math.IsInf(*values[i], 0) {
		return nil
	}
	return values[i]
}

// fahrenheitCountries report temperatures in °F.
var fahrenheitCountries = map[string]bool{
	"US": true, "PR": true, "GU": true, "VI": true, "AS": true, "MP": true, "UM": true,
	"LR": true, "MM": true, "BS": true, "BZ": true, "KY": true, "PW": true, "FM": true, "MH": true,
}

func temperatureUnit(countryCode string) string {
	if fahrenheitCountries[strings.ToUpper(countryCode)] {
		return "F"
	}
	return "C"
}

func toUnit(celsius float64, unit string) int {
	if unit == "F" {
		return int(math.Round(celsius*9/5 + 32))
	}
	return int(math.Round(celsius))
}

func containsDay(days []string, wd time.Weekday) bool {
	for _, d := range days {
		if dayIndex[d] == wd && validDays[d] {
			return true
		}
	}
	return false
}

// windowInstants returns the window's start and end on day (local midnight in
// the brief's zone).
func windowInstants(day time.Time, startHHMM, endHHMM string) (time.Time, time.Time, bool) {
	sh, sm, err1 := parseScheduleTime(startHHMM)
	eh, em, err2 := parseScheduleTime(endHHMM)
	if err1 != nil || err2 != nil {
		return time.Time{}, time.Time{}, false
	}
	loc := day.Location()
	start := time.Date(day.Year(), day.Month(), day.Day(), sh, sm, 0, 0, loc)
	end := time.Date(day.Year(), day.Month(), day.Day(), eh, em, 0, 0, loc)
	return start, end, end.After(start)
}

func weatherLine(r *BriefWeather) string {
	place := shortPlace(r.Place)
	switch r.Mode {
	case WeatherModeDaily:
		if r.Status != WeatherStatusForecast {
			return fmt.Sprintf("%s's forecast for %s couldn't be checked, so this brief can't say what the weather will be.", r.Day, place)
		}
		line := fmt.Sprintf("%s's forecast for %s: %s, high %d°%s, low %d°%s", r.Day, place,
			lowerFirst(r.Condition), *r.High, r.Unit, *r.Low, r.Unit)
		if r.PrecipitationChance != nil {
			line += fmt.Sprintf(", %d%% chance of precipitation", *r.PrecipitationChance)
		}
		return line + "."
	case WeatherModeRoutine:
		what := routineLabel(r.RoutineLabel)
		window := FormatWindow(r.WindowStart, r.WindowEnd)
		switch r.Status {
		case WeatherStatusRain:
			return fmt.Sprintf("Rain is forecast during your %s on %s (%s) in %s.", what, r.Day, window, place)
		case WeatherStatusUnavailable:
			return fmt.Sprintf("The forecast for your %s on %s (%s) in %s couldn't be checked, so this brief can't say whether it will rain.", what, r.Day, window, place)
		case WeatherStatusWindowPassed:
			return fmt.Sprintf("Your %s on %s (%s) had ended before this brief was prepared, so rain wasn't checked.", what, r.Day, window)
		}
	}
	return ""
}

func routineLabel(label string) string {
	if label = strings.TrimSpace(label); label != "" {
		return label
	}
	return defaultRoutineLabel
}

// shortPlace is the town's own name, without its region and country.
func shortPlace(label string) string {
	name, _, _ := strings.Cut(label, ",")
	if name = strings.TrimSpace(name); name != "" {
		return name
	}
	return label
}

func lowerFirst(s string) string {
	r, size := utf8.DecodeRuneInString(s)
	if r == utf8.RuneError || len(s) > size && unicode.IsUpper(rune(s[size])) {
		return s
	}
	return string(unicode.ToLower(r)) + s[size:]
}

// FormatClock renders "HH:MM" as "7:00 AM".
func FormatClock(hhmm string) string {
	t, err := time.Parse("15:04", hhmm)
	if err != nil {
		return hhmm
	}
	return t.Format("3:04 PM")
}

// FormatWindow renders a window as "7:00–8:00 AM", or "11:30 AM–12:30 PM"
// when it crosses noon.
func FormatWindow(start, end string) string {
	s, errS := time.Parse("15:04", start)
	e, errE := time.Parse("15:04", end)
	if errS != nil || errE != nil {
		return start + "–" + end
	}
	if s.Format("PM") == e.Format("PM") {
		return s.Format("3:04") + "–" + e.Format("3:04 PM")
	}
	return s.Format("3:04 PM") + "–" + e.Format("3:04 PM")
}
