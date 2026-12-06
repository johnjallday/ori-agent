package dailybrief

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/llm"
)

func newWeatherService(t *testing.T) (*Service, *SQLiteStore) {
	t.Helper()
	store := newTestStore(t)
	svc := NewService(store, nil)
	svc.SetWeatherStore(store)
	return svc, store
}

func TestSQLiteStore_WeatherDefaultsOffAndRoundTrips(t *testing.T) {
	store := newTestStore(t)
	ctx := context.Background()
	got, err := store.GetWeather(ctx, "hq")
	if err != nil || got.Enabled || got.Place != nil || got.InvitationDismissed || got.WorkspaceID != "hq" {
		t.Fatalf("fresh weather = %+v, %v; want off", got, err)
	}
	ride := tuesdayRide()
	ride.InvitationDismissed = true
	if err := store.UpsertWeather(ctx, ride); err != nil {
		t.Fatal(err)
	}
	got, err = store.GetWeather(ctx, "hq")
	if err != nil {
		t.Fatal(err)
	}
	if !got.Enabled || got.Mode != WeatherModeRoutine || got.Place == nil || *got.Place != *ride.Place ||
		strings.Join(got.RoutineDays, ",") != "tue" || got.WindowStart != "07:00" || got.WindowEnd != "08:00" ||
		got.RoutineLabel != "ride" || !got.InvitationDismissed || got.UpdatedAt.IsZero() {
		t.Fatalf("round trip = %+v place %+v", got, got.Place)
	}
	if other, _ := store.GetWeather(ctx, "other-hq"); other.Enabled {
		t.Fatal("one HQ's weather leaked onto another workspace")
	}
}

func TestService_WeatherAddDismissAndTurnOff(t *testing.T) {
	svc, store := newWeatherService(t)
	ctx := context.Background()

	dismissed, err := svc.DismissWeatherInvitation(ctx, "hq")
	if err != nil || !dismissed.InvitationDismissed || dismissed.Enabled {
		t.Fatalf("Not now = %+v, %v", dismissed, err)
	}
	if _, err := store.GetConfig(ctx, "hq"); !errors.Is(err, ErrConfigNotFound) {
		t.Fatal("Not now touched the brief's settings")
	}

	saved, err := svc.SaveWeather(ctx, *tuesdayRide())
	if err != nil {
		t.Fatal(err)
	}
	if !saved.Enabled || !saved.InvitationDismissed || saved.Place.Label != "New York, New York, United States" {
		t.Fatalf("saved = %+v", saved)
	}
	if _, err := store.GetConfig(ctx, "hq"); !errors.Is(err, ErrConfigNotFound) {
		t.Fatal("Add to my brief changed the brief's schedule")
	}

	off, err := svc.TurnOffWeather(ctx, "hq")
	if err != nil {
		t.Fatal(err)
	}
	if off.Enabled || off.Place != nil || off.Mode != "" || len(off.RoutineDays) != 0 || !off.InvitationDismissed {
		t.Fatalf("turned off = %+v; the town and window must be forgotten", off)
	}
	if report := BuildWeatherReport(ctx, &fakeForecaster{err: errors.New("must not be asked")}, off, nyBrief(), tuesday, time.Now()); report != nil {
		t.Fatalf("a brief after turning weather off has weather: %+v", report)
	}

	if _, err := svc.SaveWeather(ctx, WeatherConfig{WorkspaceID: "hq", Mode: WeatherModeDaily}); !errors.Is(err, ErrInvalidWeather) {
		t.Fatalf("a choice without a town = %v", err)
	}
}

// The quest hooks (quests-one-list FR12): a save that leaves weather on says so,
// "Not now" says so, and a refused save or a turn-off says nothing.
func TestService_WeatherHooksFollowWhatWasSaved(t *testing.T) {
	svc, _ := newWeatherService(t)
	ctx := context.Background()
	var enabled, dismissed []string
	svc.SetOnWeatherEnabled(func(id string) { enabled = append(enabled, id) })
	svc.SetOnWeatherInvitationDismissed(func(id string) { dismissed = append(dismissed, id) })

	if _, err := svc.DismissWeatherInvitation(ctx, " hq "); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SaveWeather(ctx, WeatherConfig{WorkspaceID: "hq", Mode: WeatherModeDaily}); !errors.Is(err, ErrInvalidWeather) {
		t.Fatalf("a choice without a town = %v", err)
	}
	if len(enabled) != 0 {
		t.Fatalf("a refused save reported weather on: %v", enabled)
	}
	if _, err := svc.SaveWeather(ctx, *tuesdayRide()); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.TurnOffWeather(ctx, "hq"); err != nil {
		t.Fatal(err)
	}
	if strings.Join(enabled, ",") != "hq" || strings.Join(dismissed, ",") != "hq" {
		t.Fatalf("enabled %v, dismissed %v", enabled, dismissed)
	}
}

func TestService_WeatherUnwiredIsUnavailable(t *testing.T) {
	svc := NewService(newTestStore(t), nil)
	if _, err := svc.GetWeather(context.Background(), "hq"); !errors.Is(err, ErrWeatherUnavailable) {
		t.Fatalf("GetWeather = %v", err)
	}
}

// Acceptance demo: declining the proposed change leaves the brief at 8:00;
// applying it is a separate, explicit request that moves only the time.
func TestService_ScheduleChangeOnlyWhenAskedAndOnlyAgainstThePreview(t *testing.T) {
	svc, store := newWeatherService(t)
	ctx := context.Background()
	cfg := nyBrief()
	cfg.NotifyOnReady = true
	if _, err := svc.UpdateConfig(ctx, cfg); err != nil {
		t.Fatal(err)
	}
	preview, err := svc.PreviewWeather(ctx, "local", *tuesdayRide())
	if err != nil || preview.Proposal == nil || preview.Proposal.ScheduleTime != "06:30" {
		t.Fatalf("preview = %+v, %v", preview, err)
	}
	if _, err := svc.SaveWeather(ctx, *tuesdayRide()); err != nil {
		t.Fatal(err)
	}
	kept, _ := store.GetConfig(ctx, "hq")
	if kept.ScheduleTime != "08:00" {
		t.Fatalf("declining the change still moved the brief to %s", kept.ScheduleTime)
	}

	stale := *preview.Proposal
	stale.ConfigRevision--
	if _, err := svc.ApplyScheduleChange(ctx, "hq", "local", stale); !errors.Is(err, ErrConfigChanged) {
		t.Fatalf("a proposal from older settings = %v", err)
	}

	moved, err := svc.ApplyScheduleChange(ctx, "hq", "local", *preview.Proposal)
	if err != nil {
		t.Fatal(err)
	}
	if moved.ScheduleTime != "06:30" || !moved.NotifyOnReady || !moved.ScheduleEnabled ||
		strings.Join(moved.ScheduleDays, ",") != "mon,tue,wed,thu,fri" || moved.Timezone != "America/New_York" {
		t.Fatalf("moved = %+v", moved)
	}
	if _, err := svc.ApplyScheduleChange(ctx, "hq", "local", *preview.Proposal); !errors.Is(err, ErrConfigChanged) {
		t.Fatalf("replaying an applied proposal = %v", err)
	}
	if again, _ := svc.PreviewWeather(ctx, "local", *tuesdayRide()); len(again.Mismatches) != 0 || again.Proposal != nil {
		t.Fatalf("after the move the preview still objects: %+v", again)
	}
}

func TestService_ScheduleChangeOnANewHQStartsFromDefaults(t *testing.T) {
	svc, store := newWeatherService(t)
	ctx := context.Background()
	preview, err := svc.PreviewWeather(ctx, "local", *tuesdayRide())
	if err != nil || preview.Proposal == nil || preview.Proposal.ConfigRevision != 0 || !preview.Proposal.EnableSchedule {
		t.Fatalf("new HQ preview = %+v, %v", preview.Proposal, err)
	}
	cfg, err := svc.ApplyScheduleChange(ctx, "hq", "local", *preview.Proposal)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.ScheduleEnabled || cfg.ScheduleTime != "06:30" {
		t.Fatalf("cfg = %+v", cfg)
	}
	if _, err := store.GetConfig(ctx, "hq"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ApplyScheduleChange(ctx, "hq", "local", ScheduleProposal{ConfigRevision: cfg.ConfigRevision}); !errors.Is(err, ErrInvalidWeather) {
		t.Fatalf("an empty change = %v", err)
	}
}

type promptCapture struct {
	prompt   string
	response string
}

func (p *promptCapture) Chat(_ context.Context, req llm.ChatRequest) (*llm.ChatResponse, error) {
	for _, m := range req.Messages {
		p.prompt += m.Content
	}
	return &llm.ChatResponse{Content: p.response}, nil
}

// The forecast is host-written: the model never sees it, cannot replace it,
// and a brief made without the model carries the same line.
func TestSynthesizer_WeatherIsHostWritten(t *testing.T) {
	now := time.Now()
	weather := &BriefWeather{Mode: WeatherModeRoutine, Status: WeatherStatusRain, Place: "New York", Day: "Tuesday",
		Line: "Rain is forecast during your ride on Tuesday (7:00–8:00 AM) in New York."}
	snap := sampleSnapshot(now)
	snap.Weather = weather
	chat := &promptCapture{response: `{"opening_summary":"Clear skies all day.","needs_attention":[],"since_last_brief":[],"todays_plan":[],"resume":[],"suggested_actions":[],
		"weather":{"mode":"routine","status":"dry","line":"No rain today."}}`}
	for name, s := range map[string]*Synthesizer{
		"with the model":    {Resolver: resolverFor(snap, nil, nil), Chat: chat},
		"without the model": {Resolver: resolverFor(snap, nil, nil)},
	} {
		result, err := s.Generate(context.Background(), GenerationRequest{}, Config{})
		if err != nil {
			t.Fatal(err)
		}
		var content BriefContent
		if err := json.Unmarshal([]byte(result.ContentJSON), &content); err != nil {
			t.Fatal(err)
		}
		if content.Weather == nil || *content.Weather != *weather {
			t.Fatalf("%s: weather = %+v", name, content.Weather)
		}
	}
	if chat.prompt == "" || strings.Contains(chat.prompt, "Rain is forecast") || strings.Contains(chat.prompt, `"weather"`) {
		t.Fatalf("the synthesis prompt carried the forecast: %q", chat.prompt)
	}
}
