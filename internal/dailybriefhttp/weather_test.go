package dailybriefhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

type fakePlaces struct {
	available bool
	place     dailybrief.WeatherPlace
	err       error
	lookups   []string
}

func (f *fakePlaces) Available() bool { return f.available }

func (f *fakePlaces) LookupPlace(_ context.Context, town string) (dailybrief.WeatherPlace, error) {
	f.lookups = append(f.lookups, town)
	return f.place, f.err
}

func newWeatherHandler(t *testing.T) (*Handler, *personalhq.Service, *session.SQLiteStore) {
	t.Helper()
	db, err := database.Open(context.Background(), &database.Config{InMemory: true, WALMode: false})
	if err != nil {
		t.Fatalf("database.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	workspaces := session.NewSQLiteStore(db)
	hq := personalhq.NewService(userprofile.NewSQLiteStore(db), workspaces)
	store := dailybrief.NewSQLiteStore(db)
	svc := dailybrief.NewService(store, fakeGenerator{})
	svc.SetWeatherStore(store)
	return NewHandler(svc, hq, userprofile.LocalUserProvider{}), hq, workspaces
}

func call(t *testing.T, handler http.HandlerFunc, method, path, body string) (int, map[string]any) {
	t.Helper()
	var reader *bytes.Buffer
	if body != "" {
		reader = bytes.NewBufferString(body)
	} else {
		reader = &bytes.Buffer{}
	}
	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

const nycPlace = `{"label":"New York, New York, United States","latitude":40.71,"longitude":-74.01,"timezone":"America/New_York","country_code":"US"}`

const tuesdayRide = `{"mode":"routine","place":` + nycPlace + `,"routine_days":["tue"],"window_start":"07:00","window_end":"08:00","routine_label":"ride"}`

func TestWeather_NoHQIsNotFound(t *testing.T) {
	h, _, _ := newWeatherHandler(t)
	if code, _ := call(t, h.GetWeather, http.MethodGet, "/api/personal-hq/brief/weather", ""); code != http.StatusNotFound {
		t.Fatalf("GET without an HQ = %d", code)
	}
	if code, _ := call(t, h.SaveWeather, http.MethodPut, "/api/personal-hq/brief/weather", tuesdayRide); code != http.StatusNotFound {
		t.Fatalf("PUT without an HQ = %d", code)
	}
}

func TestWeather_NotNowAddAndTurnOff(t *testing.T) {
	h, hq, workspaces := newWeatherHandler(t)
	designateHQ(t, hq, workspaces, "hq-1")

	code, body := call(t, h.GetWeather, http.MethodGet, "/api/personal-hq/brief/weather", "")
	weather := body["weather"].(map[string]any)
	if code != http.StatusOK || weather["enabled"] != false || weather["invitation_dismissed"] != false || body["available"] != false {
		t.Fatalf("fresh weather = %d %v", code, body)
	}

	code, body = call(t, h.DismissWeatherInvitation, http.MethodPost, "/api/personal-hq/brief/weather/invitation", "{}")
	if code != http.StatusOK || body["weather"].(map[string]any)["invitation_dismissed"] != true {
		t.Fatalf("Not now = %d %v", code, body)
	}

	code, body = call(t, h.SaveWeather, http.MethodPut, "/api/personal-hq/brief/weather", tuesdayRide)
	weather = body["weather"].(map[string]any)
	if code != http.StatusOK || weather["enabled"] != true || weather["mode"] != "routine" ||
		weather["place"].(map[string]any)["label"] != "New York, New York, United States" {
		t.Fatalf("Add to my brief = %d %v", code, body)
	}

	code, body = call(t, h.SaveWeather, http.MethodPut, "/api/personal-hq/brief/weather",
		`{"mode":"routine","place":`+nycPlace+`,"routine_days":["tue"],"window_start":"08:00","window_end":"07:00"}`)
	if code != http.StatusBadRequest || body["message"] != "the window must end after it starts, on the same day" {
		t.Fatalf("a backwards window = %d %v", code, body)
	}

	code, body = call(t, h.TurnOffWeather, http.MethodDelete, "/api/personal-hq/brief/weather", "")
	weather = body["weather"].(map[string]any)
	if code != http.StatusOK || weather["enabled"] != false || weather["place"] != nil || weather["invitation_dismissed"] != true {
		t.Fatalf("turn off = %d %v", code, body)
	}
}

func TestWeather_LookupConfirmsWithoutSaving(t *testing.T) {
	h, hq, workspaces := newWeatherHandler(t)
	designateHQ(t, hq, workspaces, "hq-1")

	if code, _ := call(t, h.LookupWeatherPlace, http.MethodPost, "/api/personal-hq/brief/weather/lookup", `{"town":"New York"}`); code != http.StatusServiceUnavailable {
		t.Fatalf("lookup without a provider = %d", code)
	}

	places := &fakePlaces{available: true, place: dailybrief.WeatherPlace{Label: "New York, New York, United States", Latitude: 40.71, Longitude: -74.01}}
	h.SetWeatherPlaces(places)
	code, body := call(t, h.LookupWeatherPlace, http.MethodPost, "/api/personal-hq/brief/weather/lookup", `{"town":" New York "}`)
	if code != http.StatusOK || body["place"].(map[string]any)["label"] != "New York, New York, United States" ||
		len(places.lookups) != 1 || places.lookups[0] != "New York" {
		t.Fatalf("lookup = %d %v %v", code, body, places.lookups)
	}
	_, body = call(t, h.GetWeather, http.MethodGet, "/api/personal-hq/brief/weather", "")
	if body["weather"].(map[string]any)["enabled"] != false || body["available"] != true {
		t.Fatalf("a lookup saved something: %v", body)
	}

	if code, _ := call(t, h.LookupWeatherPlace, http.MethodPost, "/api/personal-hq/brief/weather/lookup", `{"town":"  "}`); code != http.StatusBadRequest {
		t.Fatalf("a blank town = %d", code)
	}
	places.place = dailybrief.WeatherPlace{}
	if code, _ := call(t, h.LookupWeatherPlace, http.MethodPost, "/api/personal-hq/brief/weather/lookup", `{"town":"Nowhereville"}`); code != http.StatusNotFound {
		t.Fatalf("no match = %d", code)
	}
	places.err = errors.New("dial tcp geocoding-api.open-meteo.com?name=Nowhereville: refused")
	code, body = call(t, h.LookupWeatherPlace, http.MethodPost, "/api/personal-hq/brief/weather/lookup", `{"town":"Nowhereville"}`)
	if code != http.StatusServiceUnavailable || body["message"] != "Town lookup unavailable" {
		t.Fatalf("provider failure = %d %v", code, body)
	}
}

// Acceptance demo over HTTP: the preview names the too-late 8:00 brief and
// offers 6:30; adding weather keeps 8:00; the change is its own request, and
// one computed against older settings is refused.
func TestWeather_PreviewNeverReschedulesAndTheChangeIsSeparate(t *testing.T) {
	h, hq, workspaces := newWeatherHandler(t)
	designateHQ(t, hq, workspaces, "hq-1")
	if code, _ := call(t, h.UpdateConfig, http.MethodPut, "/api/personal-hq/brief/config",
		`{"timezone":"America/New_York","schedule_time":"08:00","schedule_days":["mon","tue","wed","thu","fri"],"schedule_enabled":true,"notify_on_ready":true}`); code != http.StatusOK {
		t.Fatalf("config = %d", code)
	}

	code, body := call(t, h.PreviewWeather, http.MethodPost, "/api/personal-hq/brief/weather/preview", tuesdayRide)
	preview := body["preview"].(map[string]any)
	proposal, _ := preview["proposal"].(map[string]any)
	mismatches := preview["mismatches"].([]any)
	if code != http.StatusOK || len(mismatches) != 1 || mismatches[0].(map[string]any)["kind"] != "too_late" ||
		proposal["schedule_time"] != "06:30" || preview["keep"] != "Your brief stays at 8:00 AM." {
		t.Fatalf("preview = %d %v", code, body)
	}

	if code, _ := call(t, h.SaveWeather, http.MethodPut, "/api/personal-hq/brief/weather", tuesdayRide); code != http.StatusOK {
		t.Fatalf("add = %d", code)
	}
	_, body = call(t, h.GetConfig, http.MethodGet, "/api/personal-hq/brief/config", "")
	if got := body["config"].(map[string]any)["schedule_time"]; got != "08:00" {
		t.Fatalf("adding weather moved the brief to %v", got)
	}

	stale := `{"schedule_time":"06:30","config_revision":0}`
	if code, body := call(t, h.ApplyScheduleChange, http.MethodPost, "/api/personal-hq/brief/schedule-change", stale); code != http.StatusConflict {
		t.Fatalf("a stale change = %d %v", code, body)
	}
	accepted, _ := json.Marshal(proposal)
	code, body = call(t, h.ApplyScheduleChange, http.MethodPost, "/api/personal-hq/brief/schedule-change", string(accepted))
	cfg := body["config"].(map[string]any)
	if code != http.StatusOK || cfg["schedule_time"] != "06:30" || cfg["notify_on_ready"] != true {
		t.Fatalf("change = %d %v", code, body)
	}
}
