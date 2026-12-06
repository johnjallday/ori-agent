package dailybriefhttp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/dailybrief"
	"github.com/johnjallday/ori-agent/internal/database"
	"github.com/johnjallday/ori-agent/internal/personalhq"
	"github.com/johnjallday/ori-agent/internal/session"
	"github.com/johnjallday/ori-agent/internal/userprofile"
)

// fakeGenerator is a minimal dailybrief.Generator for HTTP-layer tests.
type fakeGenerator struct{}

func (fakeGenerator) Generate(ctx context.Context, req dailybrief.GenerationRequest, cfg dailybrief.Config) (dailybrief.GenerationResult, error) {
	return dailybrief.GenerationResult{Status: dailybrief.GenerationSucceeded, ContentJSON: `{"opening_summary":"ok"}`}, nil
}

func newTestHandler(t *testing.T) (*Handler, *personalhq.Service, *session.SQLiteStore) {
	t.Helper()
	db, err := database.Open(context.Background(), &database.Config{InMemory: true, WALMode: false})
	if err != nil {
		t.Fatalf("database.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	profiles := userprofile.NewSQLiteStore(db)
	workspaces := session.NewSQLiteStore(db)
	hq := personalhq.NewService(profiles, workspaces)

	briefStore := dailybrief.NewSQLiteStore(db)
	briefSvc := dailybrief.NewService(briefStore, fakeGenerator{})

	handler := NewHandler(briefSvc, hq, userprofile.LocalUserProvider{})
	return handler, hq, workspaces
}

func designateHQ(t *testing.T, hq *personalhq.Service, workspaces *session.SQLiteStore, workspaceID string) {
	t.Helper()
	ctx := context.Background()
	ws := &session.Workspace{
		ID: workspaceID, Name: workspaceID, Kind: session.WorkspaceKindWorkspace,
		OwnerUserID: userprofile.LocalUserID, Status: session.WorkspaceStatusActive,
	}
	if err := workspaces.CreateWorkspace(ctx, ws); err != nil {
		t.Fatalf("CreateWorkspace: %v", err)
	}
	if _, err := hq.Designate(ctx, userprofile.LocalUserID, workspaceID); err != nil {
		t.Fatalf("Designate: %v", err)
	}
}

func TestGetConfig_NoValidHQReturns404(t *testing.T) {
	handler, _, _ := newTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/config", nil)
	rec := httptest.NewRecorder()
	handler.GetConfig(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 with no HQ designated, got %d body=%s", rec.Code, rec.Body.String())
	}
}

func TestGetConfig_ReturnsDefaultsWhenUnconfigured(t *testing.T) {
	handler, hq, workspaces := newTestHandler(t)
	designateHQ(t, hq, workspaces, "ws-hq")

	req := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/config", nil)
	rec := httptest.NewRecorder()
	handler.GetConfig(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var got struct {
		Config     dailybrief.Config `json:"config"`
		Configured bool              `json:"configured"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if got.Configured {
		t.Fatal("expected configured=false before any config is saved")
	}
	if got.Config.Timezone != "UTC" {
		t.Fatalf("expected default timezone UTC, got %q", got.Config.Timezone)
	}
}

func TestUpdateConfigThenGetConfigRoundTrips(t *testing.T) {
	handler, hq, workspaces := newTestHandler(t)
	designateHQ(t, hq, workspaces, "ws-hq")

	putReq := httptest.NewRequest(http.MethodPut, "/api/personal-hq/brief/config", bytes.NewBufferString(`{"timezone":"America/New_York","notify_on_ready":true}`))
	putReq.Header.Set("Content-Type", "application/json")
	putRec := httptest.NewRecorder()
	handler.UpdateConfig(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT status = %d body=%s", putRec.Code, putRec.Body.String())
	}

	getReq := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/config", nil)
	getRec := httptest.NewRecorder()
	handler.GetConfig(getRec, getReq)
	var got struct {
		Config     dailybrief.Config `json:"config"`
		Configured bool              `json:"configured"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !got.Configured || got.Config.Timezone != "America/New_York" || !got.Config.NotifyOnReady {
		t.Fatalf("config did not round-trip: %#v", got)
	}
}

func TestGetCurrent_NoRevisionYetReturnsNil(t *testing.T) {
	handler, hq, workspaces := newTestHandler(t)
	designateHQ(t, hq, workspaces, "ws-hq")

	req := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/current", nil)
	rec := httptest.NewRecorder()
	handler.GetCurrent(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var got struct {
		Revision *dailybrief.Revision `json:"revision"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if got.Revision != nil {
		t.Fatalf("expected nil revision before any generation, got %#v", got.Revision)
	}
}

// TestRequestFirstOpenGeneratesInBackgroundThenCurrentReflectsIt covers task
// 7.4: the request returns immediately (never blocking), and the brief
// becomes available shortly after via polling.
func TestRequestFirstOpenGeneratesInBackgroundThenCurrentReflectsIt(t *testing.T) {
	handler, hq, workspaces := newTestHandler(t)
	designateHQ(t, hq, workspaces, "ws-hq")

	req := httptest.NewRequest(http.MethodPost, "/api/personal-hq/brief/open", nil)
	rec := httptest.NewRecorder()
	handler.RequestFirstOpen(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202 Accepted immediately, got %d body=%s", rec.Code, rec.Body.String())
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		getReq := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/current", nil)
		getRec := httptest.NewRecorder()
		handler.GetCurrent(getRec, getReq)
		var got struct {
			Revision *dailybrief.Revision `json:"revision"`
		}
		_ = json.Unmarshal(getRec.Body.Bytes(), &got)
		if got.Revision != nil {
			return // success
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("expected the background generation to produce a current revision within the deadline")
}

func TestRequestRefresh_RejectsWrongVerb(t *testing.T) {
	handler, _, _ := newTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/refresh", nil)
	rec := httptest.NewRecorder()
	handler.RequestRefresh(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405, got %d", rec.Code)
	}
}

func TestGetStatus_IdleWhenNothingRunning(t *testing.T) {
	handler, hq, workspaces := newTestHandler(t)
	designateHQ(t, hq, workspaces, "ws-hq")

	req := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/status", nil)
	rec := httptest.NewRecorder()
	handler.GetStatus(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var got struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if got.Status != "idle" {
		t.Fatalf("expected idle status, got %q", got.Status)
	}
}

func TestServiceUnavailableWhenNotConfigured(t *testing.T) {
	handler := NewHandler(nil, nil, userprofile.LocalUserProvider{})
	req := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/current", nil)
	rec := httptest.NewRecorder()
	handler.GetCurrent(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503, got %d", rec.Code)
	}
}

// markSeen posts to the seen endpoint and returns the status and "seen" flag.
func markSeen(t *testing.T, handler *Handler) (int, bool) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/personal-hq/brief/seen", nil)
	rec := httptest.NewRecorder()
	handler.MarkSeen(rec, req)
	var got struct {
		Seen bool `json:"seen"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &got)
	return rec.Code, got.Seen
}

// The Daily Brief panel reports the brief it is showing. With a brief to show
// the listener is told; the report can be repeated without harm.
func TestMarkSeen_TellsTheListenerWhenTheHQHasABrief(t *testing.T) {
	handler, hq, workspaces := newTestHandler(t)
	designateHQ(t, hq, workspaces, "ws-hq")
	ctx := context.Background()
	if _, err := handler.service.UpdateConfig(ctx, dailybrief.Config{WorkspaceID: "ws-hq", UserID: userprofile.LocalUserID}); err != nil {
		t.Fatalf("UpdateConfig: %v", err)
	}
	if _, err := handler.service.RequestGenerationNow(ctx, "ws-hq", userprofile.LocalUserID, dailybrief.TriggerManual); err != nil {
		t.Fatalf("RequestGenerationNow: %v", err)
	}

	current, err := handler.service.GetCurrent(ctx, "ws-hq")
	if err != nil {
		t.Fatalf("GetCurrent: %v", err)
	}
	var told []BriefSeen
	handler.SetOnBriefSeen(func(seen BriefSeen) { told = append(told, seen) })

	for attempt := range 2 {
		code, seen := markSeen(t, handler)
		if code != http.StatusOK || !seen {
			t.Fatalf("attempt %d: status=%d seen=%t, want 200 and seen", attempt, code, seen)
		}
	}
	// Each report names the brief shown, so a listener can count one day's
	// brief once (quests-this-week FR33).
	want := BriefSeen{UserID: userprofile.LocalUserID, WorkspaceID: "ws-hq", RevisionID: current.ID, LocalDate: current.LocalDate}
	if len(told) != 2 || told[0] != want || told[1] != want || want.LocalDate == "" {
		t.Fatalf("listener told %+v, want %+v on each report", told, want)
	}
}

// A report with nothing to back it changes nothing: no brief means not seen,
// and no HQ means there is no panel to have shown one.
func TestMarkSeen_TellsNoOneWithoutABrief(t *testing.T) {
	handler, hq, workspaces := newTestHandler(t)
	fires := 0
	handler.SetOnBriefSeen(func(BriefSeen) { fires++ })

	if code, _ := markSeen(t, handler); code != http.StatusNotFound {
		t.Fatalf("no HQ: status = %d, want 404", code)
	}

	designateHQ(t, hq, workspaces, "ws-hq")
	code, seen := markSeen(t, handler)
	if code != http.StatusOK || seen {
		t.Fatalf("HQ with no brief: status=%d seen=%t, want 200 and not seen", code, seen)
	}
	if fires != 0 {
		t.Fatalf("listener fired %d times with no brief to show", fires)
	}

	// Unset, a report is simply accepted.
	handler.SetOnBriefSeen(nil)
	if code, _ := markSeen(t, handler); code != http.StatusOK {
		t.Fatalf("no listener: status = %d, want 200", code)
	}
}

func TestMarkSeen_RejectsWrongVerbAndAnUnconfiguredService(t *testing.T) {
	handler, _, _ := newTestHandler(t)
	req := httptest.NewRequest(http.MethodGet, "/api/personal-hq/brief/seen", nil)
	rec := httptest.NewRecorder()
	handler.MarkSeen(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET: status = %d, want 405", rec.Code)
	}

	unconfigured := NewHandler(nil, nil, userprofile.LocalUserProvider{})
	if code, _ := markSeen(t, unconfigured); code != http.StatusServiceUnavailable {
		t.Fatalf("unconfigured: status = %d, want 503", code)
	}
}
