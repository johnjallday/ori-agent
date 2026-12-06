package progressionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/progression"
	"github.com/johnjallday/ori-agent/internal/types"
	ws "github.com/johnjallday/ori-agent/internal/workspace"
)

// memStore is an in-memory progression.StateStore for tests.
type memStore struct{ state types.ProgressionState }

func (m *memStore) GetProgression() types.ProgressionState { return m.state }
func (m *memStore) SetProgression(p types.ProgressionState) error {
	m.state = p
	return nil
}

func newHandler() (*Handler, *progression.Engine) {
	engine := progression.New(&memStore{})
	return NewHandler(engine), engine
}

func decodeStatus(t *testing.T, body []byte) progression.Status {
	t.Helper()
	var st progression.Status
	if err := json.Unmarshal(body, &st); err != nil {
		t.Fatalf("decode status: %v (body=%s)", err, body)
	}
	return st
}

func TestGetStatus(t *testing.T) {
	h, _ := newHandler()
	rec := httptest.NewRecorder()
	h.GetStatus(rec, httptest.NewRequest(http.MethodGet, "/api/progression", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status code = %d, want 200", rec.Code)
	}
	st := decodeStatus(t, rec.Body.Bytes())
	if st.TotalTiers != progression.TotalTiers {
		t.Fatalf("total_tiers = %d, want %d", st.TotalTiers, progression.TotalTiers)
	}
	if st.CurrentTier != 1 {
		t.Fatalf("fresh install current_tier = %d, want 1", st.CurrentTier)
	}
	if len(st.Tiers) == 0 {
		t.Fatal("expected tiers in status")
	}
}

// The Quests card renders from `missions`, so the JSON must carry the
// featured quests with their order, featured flag, and resolved state.
func TestGetStatus_IncludesResolvedMissions(t *testing.T) {
	engine := progression.New(&memStore{},
		progression.WithGraph(progression.PersonalAssistantGraph()),
		progression.WithMissionContext(func() progression.MissionContext { return progression.MissionContext{} }),
	)
	rec := httptest.NewRecorder()
	NewHandler(engine).GetStatus(rec, httptest.NewRequest(http.MethodGet, "/api/progression", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status code = %d, want 200", rec.Code)
	}

	var raw struct {
		Missions []map[string]any `json:"missions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode: %v", err)
	}
	// Six to start, the three optional missions of the second brain's first
	// week, then the two that run in the HQ's Quests panel. The milestones
	// follow in their own section (quests-milestones).
	var firsts []map[string]any
	for _, mission := range raw.Missions {
		if mission["section"] == "milestones" {
			continue
		}
		firsts = append(firsts, mission)
	}
	if len(firsts) != 11 || len(raw.Missions) == len(firsts) {
		t.Fatalf("missions = %d with %d firsts, want 11 firsts then the milestones (body=%s)", len(raw.Missions), len(firsts), rec.Body.String())
	}
	for i, mission := range firsts {
		if order, _ := mission["order"].(float64); int(order) != i+1 {
			t.Fatalf("missions[%d].order = %v, want %d", i, mission["order"], i+1)
		}
		if featured, _ := mission["featured"].(bool); !featured {
			t.Fatalf("missions[%d].featured = %v", i, mission["featured"])
		}
		// Before the hire, every mission after the first carries the server's
		// lock; the widget never decides it (PRD FR7, FR31).
		locked, _ := mission["locked"].(bool)
		if locked != (i > 0) {
			t.Fatalf("missions[%d].locked = %v", i, mission["locked"])
		}
		// Each says what it really waits on (quests-one-list FR4), and every
		// mission is a first (FR2).
		if mission["section"] != "firsts" {
			t.Fatalf("missions[%d].section = %v", i, mission["section"])
		}
		wantReason := ""
		switch mission["id"] {
		case progression.SecondBrainQuestID, progression.ShowFolderQuestID,
			progression.ConnectSourceQuestID, progression.FirstBriefQuestID,
			progression.ScanRecentAppsQuestID, progression.AddWeatherQuestID:
			wantReason = "After you build your HQ"
			action, _ := mission["locked_action"].(map[string]any)
			if action["kind"] != "hq_card" || action["label"] != "Build My HQ" {
				t.Fatalf("locked_action = %v", mission["locked_action"])
			}
		case progression.FolderFirstLookQuestID:
			wantReason = "After you show a folder"
		case progression.CaptureFirstNoteQuestID, progression.SaveFirstJournalQuestID, progression.GiveProjectQuestID:
			wantReason = "After you set up your notes"
		}
		if i > 0 && mission["locked_reason"] != wantReason {
			t.Fatalf("missions[%d].locked_reason = %v, want %q", i, mission["locked_reason"], wantReason)
		}
	}
	if raw.Missions[3]["id"] != progression.FolderFirstLookQuestID {
		t.Fatalf("missions[3] = %v, want See what your assistant found", raw.Missions[3]["id"])
	}
	if raw.Missions[0]["id"] != progression.MeetAssistantQuestID || raw.Missions[1]["id"] != progression.SecondBrainQuestID ||
		raw.Missions[2]["id"] != progression.ShowFolderQuestID {
		t.Fatalf("missions[0..2] = %v, %v, %v", raw.Missions[0]["id"], raw.Missions[1]["id"], raw.Missions[2]["id"])
	}
	// The first-week missions come last, in the order the week goes.
	for offset, id := range progression.SecondBrainFirstWeekQuestIDs() {
		if raw.Missions[6+offset]["id"] != id {
			t.Fatalf("missions[%d] = %v, want %s", 6+offset, raw.Missions[6+offset]["id"], id)
		}
	}
	if _, present := raw.Missions[0]["locked_reason"]; present {
		t.Fatalf("an unlocked mission sent a lock reason: %v", raw.Missions[0])
	}

	// A graph without featured quests still sends an empty list, never null.
	h, _ := newHandler()
	rec = httptest.NewRecorder()
	h.GetStatus(rec, httptest.NewRequest(http.MethodGet, "/api/progression", nil))
	if !strings.Contains(rec.Body.String(), `"missions":[]`) {
		t.Fatalf("built-in graph missions not an empty list: %s", rec.Body.String())
	}
}

func TestGetStatus_RejectsNonGet(t *testing.T) {
	h, _ := newHandler()
	rec := httptest.NewRecorder()
	h.GetStatus(rec, httptest.NewRequest(http.MethodPost, "/api/progression", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status code = %d, want 405", rec.Code)
	}
}

func TestDismiss(t *testing.T) {
	h, _ := newHandler()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/progression/dismiss", strings.NewReader(`{"dismissed":true}`))
	h.Dismiss(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status code = %d, want 200", rec.Code)
	}
	if !decodeStatus(t, rec.Body.Bytes()).Dismissed {
		t.Fatal("expected dismissed=true in response")
	}
}

func TestReset(t *testing.T) {
	h, engine := newHandler()
	engine.HandleEvent(ws.Event{Type: ws.EventMessageSent})
	if engine.Status().CompletedCount == 0 {
		t.Fatal("precondition: expected a completion before reset")
	}

	rec := httptest.NewRecorder()
	h.Reset(rec, httptest.NewRequest(http.MethodPost, "/api/progression/reset", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status code = %d, want 200", rec.Code)
	}
	if got := decodeStatus(t, rec.Body.Bytes()).CompletedCount; got != 0 {
		t.Fatalf("completed_count after reset = %d, want 0", got)
	}
}

func TestReset_CallsFirstFolderHookOnlyAfterSuccessfulEngineReset(t *testing.T) {
	h, engine := newHandler()
	engine.Complete("t1-first-message")
	calls := 0
	h.SetAfterReset(func(ctx context.Context) error {
		calls++
		if engine.HasCompleted("t1-first-message") {
			t.Fatal("hook ran before progression reset")
		}
		return nil
	})
	for range 2 {
		w := httptest.NewRecorder()
		h.Reset(w, httptest.NewRequest(http.MethodPost, "/api/progression/reset", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("reset = %d: %s", w.Code, w.Body.String())
		}
	}
	if calls != 2 {
		t.Fatalf("hook calls = %d, want two idempotent resets", calls)
	}
}

func TestSkip(t *testing.T) {
	h, _ := newHandler()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/progression/skip", strings.NewReader(`{"quest_id":"t2-build-hq"}`))
	h.Skip(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status code = %d, want 200, body=%s", rec.Code, rec.Body.String())
	}
	st := decodeStatus(t, rec.Body.Bytes())
	var found *progression.QuestView
	for _, tv := range st.Tiers {
		for i := range tv.Quests {
			if tv.Quests[i].ID == "t2-build-hq" {
				found = &tv.Quests[i]
			}
		}
	}
	if found == nil || found.Status != progression.StatusSkipped {
		t.Fatalf("expected t2-build-hq to be skipped, got %+v", found)
	}
}

func TestSkip_RejectsNonOptionalQuestWith400(t *testing.T) {
	h, _ := newHandler()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/progression/skip", strings.NewReader(`{"quest_id":"t1-first-message"}`))
	h.Skip(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status code = %d, want 400, body=%s", rec.Code, rec.Body.String())
	}
}

func TestSkip_UnknownQuestReturns404(t *testing.T) {
	h, _ := newHandler()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/progression/skip", strings.NewReader(`{"quest_id":"does-not-exist"}`))
	h.Skip(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status code = %d, want 404, body=%s", rec.Code, rec.Body.String())
	}
}

func TestSkip_MissingQuestIDReturns400(t *testing.T) {
	h, _ := newHandler()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/progression/skip", strings.NewReader(`{}`))
	h.Skip(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status code = %d, want 400, body=%s", rec.Code, rec.Body.String())
	}
}

func TestSkip_RejectsNonPost(t *testing.T) {
	h, _ := newHandler()
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/progression/skip", nil)
	h.Skip(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status code = %d, want 405", rec.Code)
	}
}

// TestSkipIsDistinctFromDismiss covers the requirement that the per-quest
// skip endpoint stays separate from the whole-widget dismiss endpoint:
// skipping one quest must not dismiss the widget, and dismissing the widget
// must not resolve any quest.
func TestSkipIsDistinctFromDismiss(t *testing.T) {
	h, _ := newHandler()

	skipRec := httptest.NewRecorder()
	h.Skip(skipRec, httptest.NewRequest(http.MethodPost, "/api/progression/skip", strings.NewReader(`{"quest_id":"t2-build-hq"}`)))
	if decodeStatus(t, skipRec.Body.Bytes()).Dismissed {
		t.Fatal("skipping a quest must not dismiss the whole widget")
	}

	dismissRec := httptest.NewRecorder()
	h.Dismiss(dismissRec, httptest.NewRequest(http.MethodPost, "/api/progression/dismiss", strings.NewReader(`{"dismissed":true}`)))
	dismissedStatus := decodeStatus(t, dismissRec.Body.Bytes())
	if dismissedStatus.ResolvedCount != 1 {
		t.Fatalf("dismiss must not change resolution state; expected the earlier skip to remain the only resolved quest, got resolved_count=%d", dismissedStatus.ResolvedCount)
	}
}

func TestNilEngine_ServiceUnavailable(t *testing.T) {
	h := NewHandler(nil)
	rec := httptest.NewRecorder()
	h.GetStatus(rec, httptest.NewRequest(http.MethodGet, "/api/progression", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status code = %d, want 503", rec.Code)
	}
}

func TestNilEngine_SkipServiceUnavailable(t *testing.T) {
	h := NewHandler(nil)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/progression/skip", strings.NewReader(`{"quest_id":"t2-build-hq"}`))
	h.Skip(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status code = %d, want 503", rec.Code)
	}
}
