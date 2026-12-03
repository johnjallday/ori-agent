package dailybrief

import (
	"fmt"
	"strings"
	"time"
)

// ScheduleMismatch is one way the brief's schedule would let a rain heads-up
// down: no schedule, a skipped day, or a brief that arrives too late.
type ScheduleMismatch struct {
	Kind string `json:"kind"` // schedule_off | day_skipped | too_late
	Text string `json:"text"`
}

// ScheduleProposal is the schedule change the preview offers. It is applied
// only when the user asks, and only against the config revision it was
// computed from.
type ScheduleProposal struct {
	EnableSchedule bool     `json:"enable_schedule,omitempty"`
	AddDays        []string `json:"add_days,omitempty"`
	ScheduleTime   string   `json:"schedule_time,omitempty"`
	ConfigRevision int      `json:"config_revision"`
	Text           string   `json:"text,omitempty"`
}

// WeatherPreview is the plain-language rule the user sees before adding
// weather to the brief.
type WeatherPreview struct {
	Summary    string             `json:"summary"`
	Timezone   string             `json:"timezone"`
	Notes      []string           `json:"notes,omitempty"`
	Mismatches []ScheduleMismatch `json:"mismatches"`
	Proposal   *ScheduleProposal  `json:"proposal,omitempty"`
	// Keep is how the brief stays when the proposal is declined.
	Keep string `json:"keep,omitempty"`
}

var dayNames = map[string]string{
	"mon": "Monday", "tue": "Tuesday", "wed": "Wednesday", "thu": "Thursday",
	"fri": "Friday", "sat": "Saturday", "sun": "Sunday",
}

// PreviewWeather describes a normalized weather choice against the brief's
// current config. It never asks the weather provider anything.
func PreviewWeather(cfg Config, wc WeatherConfig) WeatherPreview {
	tz := cfg.Timezone
	if tz == "" {
		tz = "UTC"
	}
	preview := WeatherPreview{Timezone: tz, Mismatches: []ScheduleMismatch{}}
	label := ""
	if wc.Place != nil {
		label = wc.Place.Label
	}
	if wc.Mode == WeatherModeDaily {
		preview.Summary = fmt.Sprintf("Each brief will include that day's forecast for %s.", label)
		preview.Notes = []string{"If the forecast can't be checked, the brief says so and the rest of it still arrives."}
		return preview
	}

	what := routineLabel(wc.RoutineLabel)
	window := FormatWindow(wc.WindowStart, wc.WindowEnd)
	preview.Summary = fmt.Sprintf("%s, your Daily Brief will tell you if rain is forecast in %s during your %s (%s).",
		onDays(wc.RoutineDays), shortPlace(label), what, window)
	preview.Notes = []string{
		fmt.Sprintf("Times are in %s, your Daily Brief's time zone.", tz),
		"A dry forecast adds nothing to the brief. If the forecast can't be checked, the brief says so instead of saying it won't rain.",
	}
	if wc.Place != nil && wc.Place.Timezone != "" && wc.Place.Timezone != tz {
		preview.Notes = append(preview.Notes, fmt.Sprintf(
			"%s is in %s. If you meant %s time, change the time zone in Daily Brief settings first.",
			shortPlace(label), wc.Place.Timezone, shortPlace(label)))
	}

	proposal := ScheduleProposal{ConfigRevision: cfg.ConfigRevision}
	var changes []string
	if !cfg.ScheduleEnabled {
		preview.Mismatches = append(preview.Mismatches, ScheduleMismatch{
			Kind: "schedule_off",
			Text: "Your brief isn't scheduled: it's only prepared when you open Ori, so a heads-up could come too late.",
		})
		proposal.EnableSchedule = true
		changes = append(changes, "turn your brief's schedule on")
	}
	scheduled := map[string]bool{}
	for _, d := range cfg.ScheduleDays {
		scheduled[d] = true
	}
	var missing []string
	for _, d := range wc.RoutineDays {
		if !scheduled[d] {
			missing = append(missing, d)
		}
	}
	if len(missing) > 0 {
		preview.Mismatches = append(preview.Mismatches, ScheduleMismatch{
			Kind: "day_skipped",
			Text: fmt.Sprintf("Your brief doesn't run on %s.", joinWords(names(missing), "or")),
		})
		proposal.AddDays = missing
		changes = append(changes, "run the brief on "+joinWords(names(missing), "and")+" too")
	}
	briefAt, errBrief := time.Parse("15:04", cfg.ScheduleTime)
	start, errStart := time.Parse("15:04", wc.WindowStart)
	if errBrief == nil && errStart == nil && briefAt.Add(briefLeadTime).After(start) {
		text := fmt.Sprintf("Your brief arrives at %s, after your %s starts at %s, so the heads-up would come too late.",
			FormatClock(cfg.ScheduleTime), what, FormatClock(wc.WindowStart))
		if briefAt.Before(start) {
			text = fmt.Sprintf("Your brief arrives at %s, less than 15 minutes before your %s starts at %s, so the heads-up could come too late.",
				FormatClock(cfg.ScheduleTime), what, FormatClock(wc.WindowStart))
		}
		preview.Mismatches = append(preview.Mismatches, ScheduleMismatch{Kind: "too_late", Text: text})
		if proposed := start.Add(-proposedLeadTime); proposed.Day() == start.Day() {
			proposal.ScheduleTime = proposed.Format("15:04")
			changes = append(changes, "move the brief to "+FormatClock(proposal.ScheduleTime))
		}
	}
	if len(changes) == 0 {
		return preview
	}
	text := upperFirst(joinWords(changes, "and")) + "."
	if proposal.ScheduleTime != "" {
		text += " The new time applies to every day your brief runs."
	}
	proposal.Text = text
	preview.Proposal = &proposal
	preview.Keep = keepText(cfg)
	return preview
}

// ApplyScheduleProposal returns cfg with the proposal applied: the schedule
// turned on, days added, the time moved. Nothing else changes.
func ApplyScheduleProposal(cfg Config, p ScheduleProposal) Config {
	out := cfg
	if p.EnableSchedule {
		out.ScheduleEnabled = true
	}
	if len(p.AddDays) > 0 {
		out.ScheduleDays = weekOrder(append(append([]string(nil), cfg.ScheduleDays...), p.AddDays...))
	}
	if t := strings.TrimSpace(p.ScheduleTime); t != "" {
		out.ScheduleTime = t
	}
	return out
}

func keepText(cfg Config) string {
	if !cfg.ScheduleEnabled {
		return "Your brief stays unscheduled."
	}
	return fmt.Sprintf("Your brief stays at %s.", FormatClock(cfg.ScheduleTime))
}

func onDays(days []string) string {
	ordered := weekOrder(days)
	switch strings.Join(ordered, ",") {
	case "mon,tue,wed,thu,fri,sat,sun":
		return "Every day"
	case "mon,tue,wed,thu,fri":
		return "On weekdays"
	case "sat,sun":
		return "On weekends"
	}
	plural := make([]string, 0, len(ordered))
	for _, d := range ordered {
		plural = append(plural, dayNames[d]+"s")
	}
	return "On " + joinWords(plural, "and")
}

func names(days []string) []string {
	out := make([]string, 0, len(days))
	for _, d := range days {
		out = append(out, dayNames[d])
	}
	return out
}

func joinWords(words []string, conjunction string) string {
	switch len(words) {
	case 0:
		return ""
	case 1:
		return words[0]
	case 2:
		return words[0] + " " + conjunction + " " + words[1]
	}
	return strings.Join(words[:len(words)-1], ", ") + ", " + conjunction + " " + words[len(words)-1]
}

func upperFirst(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
