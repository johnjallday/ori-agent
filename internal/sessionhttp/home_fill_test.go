package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// A Base's plugin page reads how its filling stands from the same standing its
// summary words Team and settings' line from: what the summary says, the
// glance says in a state and counts.
func TestHomeFill_SaysWhatTheSummarySaysInCounts(t *testing.T) {
	handler, store, station := fillHTTPHome(t)
	key := station.GetAssistantProgramState().Key.Normalize()
	scope := projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}
	change := func(apply func(*workspace.AssistantProgramState)) {
		t.Helper()
		if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
			state := ws.GetAssistantProgramState()
			apply(state)
			ws.SetAssistantProgramState(state)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	summary := func() (fill *projectlibrary.FillStatus, offer *projectlibrary.FillOffer) {
		t.Helper()
		response := httptest.NewRecorder()
		handler.GetAssistantLibrarySummary(response, assistantProgramRequest(http.MethodGet, "/library/summary", station.ID, ""))
		var body struct {
			Fill  *projectlibrary.FillStatus `json:"fill"`
			Offer *projectlibrary.FillOffer  `json:"fill_offer"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body.Fill, body.Offer
	}

	// Asked, with no model: the summary's reason and count.
	fill, _ := summary()
	if got := handler.HomeFill(scope); fill == nil || got != (projectlibrary.FillGlance{State: projectlibrary.GlanceNeedsOwner, Rows: fill.Unfilled, Reason: fill.Reason}) {
		t.Fatalf("no model: summary %+v, glance %+v", fill, got)
	}
	// Switched off: the summary says nothing, and the glance is quiet.
	change(func(state *workspace.AssistantProgramState) {
		now := time.Now().UTC()
		state.SongDetailsConsent.RevokedAt = &now
	})
	if fill, offer := summary(); fill != nil || offer != nil || handler.HomeFill(scope).State != projectlibrary.GlanceNone {
		t.Fatalf("switched off: %+v %+v %+v", fill, offer, handler.HomeFill(scope))
	}
	// Never asked: the summary's offer.
	change(func(state *workspace.AssistantProgramState) { state.SongDetailsConsent = nil })
	if _, offer := summary(); offer == nil || handler.HomeFill(scope) != (projectlibrary.FillGlance{State: projectlibrary.GlanceOffer, Rows: offer.Rows}) {
		t.Fatalf("never asked: offer %+v, glance %+v", offer, handler.HomeFill(scope))
	}
	// The offer names its reader for whoever asks it, also once the lead has
	// stopped asking (the lead's Not now).
	change(func(state *workspace.AssistantProgramState) {
		now := time.Now().UTC()
		state.SongDetailsOfferDismissedAt = &now
	})
	response := httptest.NewRecorder()
	handler.GetAssistantLibrarySummary(response, assistantProgramRequest(http.MethodGet, "/library/summary", station.ID, ""))
	var named struct {
		Reader   string          `json:"fill_reader"`
		Question json.RawMessage `json:"fill_question"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &named); err != nil || named.Reader == "" ||
		named.Reader != handler.librarySongDetailsFor(mustHome(t, handler, station.ID)).ReaderName || named.Question != nil {
		t.Fatalf("reader = %+v, %v", named, err)
	}
	// Read-only: quiet, as Team and settings shows no line.
	change(func(state *workspace.AssistantProgramState) { state.PluginAvailable = false })
	if got := handler.HomeFill(scope); got.State != projectlibrary.GlanceNone {
		t.Fatalf("read-only = %+v", got)
	}
	// Reading it changed nothing on the Base.
	if consent := mustHome(t, handler, station.ID).GetAssistantProgramState().GetSongDetailsConsent(); consent != nil {
		t.Fatalf("a glance wrote a consent: %+v", consent)
	}
	// No runner: quiet.
	handler.fillRunner = nil
	if got := handler.HomeFill(scope); got.State != projectlibrary.GlanceNone {
		t.Fatalf("no runner = %+v", got)
	}
	if got := (*Handler)(nil).HomeFill(scope); got.State != projectlibrary.GlanceNone {
		t.Fatalf("no handler = %+v", got)
	}
}
