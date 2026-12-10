package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/agent"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	agentstore "github.com/johnjallday/ori-agent/internal/store"
	"github.com/johnjallday/ori-agent/internal/types"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// leadAgents is the agent store a lead is looked up in.
type leadAgents map[string]*agent.Agent

func (a leadAgents) ListAgents() []string { return nil }
func (a leadAgents) CreateAgent(string, *agentstore.CreateAgentConfig) error {
	return nil
}
func (a leadAgents) DeleteAgent(string) error { return nil }
func (a leadAgents) GetAgent(name string) (*agent.Agent, bool) {
	ag, ok := a[name]
	return ag, ok
}
func (a leadAgents) SetAgent(string, *agent.Agent) error                { return nil }
func (a leadAgents) UpdateAgent(string, func(*agent.Agent) error) error { return nil }
func (a leadAgents) ClearAgents() error                                 { return nil }
func (a leadAgents) Save() error                                        { return nil }

type fillQuestionSummary struct {
	FillOffer    *projectlibrary.FillOffer `json:"fill_offer"`
	FillQuestion *libraryFillQuestion      `json:"fill_question"`
	FillRanges   string                    `json:"fill_ranges"`
}

// questionHome is fillHTTPHome never asked about its details: its offer stands.
func questionHome(t *testing.T) (*Handler, *workspace.InMemoryStore, *workspace.Workspace, func(func(*workspace.AssistantProgramState)), func() fillQuestionSummary) {
	t.Helper()
	handler, store, station := fillHTTPHome(t)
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
	change(func(state *workspace.AssistantProgramState) { state.SongDetailsConsent = nil })
	summary := func() fillQuestionSummary {
		t.Helper()
		response := httptest.NewRecorder()
		handler.GetAssistantLibrarySummary(response, assistantProgramRequest(http.MethodGet, "/library/summary", station.ID, ""))
		var out fillQuestionSummary
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &out) != nil {
			t.Fatalf("summary = %d %s", response.Code, response.Body.String())
		}
		return out
	}
	return handler, store, station, change, summary
}

func postSongDetailsOffer(handler *Handler, homeID, body string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	handler.DismissAssistantLibrarySongDetailsOffer(response, assistantProgramRequest(http.MethodPost, "/library/song-details/offer", homeID, body))
	return response
}

// The lead's question is the Base's own offer: its count, the reader's name, the
// songs nothing installed reads, and the lead who asks.
func TestLibraryFillQuestion_IsTheOfferAskedByTheLead(t *testing.T) {
	handler, store, station, change, summary := questionHome(t)
	got := summary()
	if got.FillOffer == nil || got.FillQuestion == nil || got.FillQuestion.Rows != got.FillOffer.Rows || got.FillQuestion.Rows != 3 {
		t.Fatalf("summary = %+v %+v", got.FillOffer, got.FillQuestion)
	}
	if got.FillQuestion.NotRead != nil || got.FillQuestion.Lead != nil {
		t.Fatalf("question = %+v", got.FillQuestion)
	}

	// One song of a format nothing installed reads: named by the host's table,
	// and not counted in the fill.
	change(func(state *workspace.AssistantProgramState) {
		var doc projectlibrary.Document
		if err := json.Unmarshal(state.ProjectLibrary, &doc); err != nil {
			t.Fatal(err)
		}
		for i := range doc.Entries {
			if doc.Entries[i].ID == "entry-Kept" {
				doc.Entries[i].Observations[0].Format = "logic"
			}
		}
		encoded, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		state.ProjectLibrary = encoded
	})
	got = summary()
	if got.FillQuestion == nil || got.FillQuestion.Rows != 2 || len(got.FillQuestion.NotRead) != 1 ||
		got.FillQuestion.NotRead[0] != (libraryFormatCount{Name: "Logic Pro", Count: 1}) {
		t.Fatalf("question = %+v", got.FillQuestion)
	}

	// The lead: the Base's entry agent, with its face; none when it is gone or paused.
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		ws.AgentInstances = append(ws.AgentInstances, workspace.AgentInstance{ID: "lead", Name: "Base Manager", EntryPoint: true})
		return ws.SetEntryAgentName("Base Manager")
	}); err != nil {
		t.Fatal(err)
	}
	agents := leadAgents{}
	handler.SetAgentStore(agents)
	if got := summary(); got.FillQuestion == nil || got.FillQuestion.Lead != nil {
		t.Fatalf("a lead that is gone = %+v", got.FillQuestion)
	}
	appearance := &types.AgentAppearance{Mode: types.AppearanceModeGenerated, Generated: &types.GeneratedAppearance{}}
	agents["Base Manager"] = &agent.Agent{Role: types.AgentRole("manager"), Appearance: appearance}
	if got := summary(); got.FillQuestion == nil || got.FillQuestion.Lead == nil || got.FillQuestion.Lead.Name != "Base Manager" ||
		got.FillQuestion.Lead.Role != "manager" || got.FillQuestion.Lead.Appearance == nil {
		t.Fatalf("lead = %+v", got.FillQuestion)
	}
	agents["Base Manager"].Status = types.AgentStatusDisabled
	if got := summary(); got.FillQuestion == nil || got.FillQuestion.Lead != nil {
		t.Fatalf("a paused lead = %+v", got.FillQuestion)
	}

	// A folder fed into the Base that asks, or was answered, is the one question.
	asked := ""
	handler.SetFolderSongsAskedHook(func(_ context.Context, homeID string) bool { asked = homeID; return true })
	if got := summary(); got.FillQuestion != nil || got.FillOffer == nil || asked != station.ID {
		t.Fatalf("with a fed folder's offer: %+v %+v (%q)", got.FillQuestion, got.FillOffer, asked)
	}
	handler.SetFolderSongsAskedHook(nil)

	// No offer, no question: details switched off, or a read-only Base.
	change(func(state *workspace.AssistantProgramState) { state.PluginAvailable = false })
	if got := summary(); got.FillQuestion != nil {
		t.Fatalf("read-only = %+v", got.FillQuestion)
	}
}

// Not now is remembered as "answered" only: no consent, no fill, Team and
// settings keeps its offer, and the lead does not ask again.
func TestDismissAssistantLibrarySongDetailsOffer_RecordsNoConsent(t *testing.T) {
	handler, _, station, change, summary := questionHome(t)
	for _, body := range []string{``, `{}`, `{"request_id":" "}`, `{"request_id":"a","learn":true}`} {
		if response := postSongDetailsOffer(handler, station.ID, body); response.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	for range 2 {
		response := postSongDetailsOffer(handler, station.ID, `{"request_id":"not-now"}`)
		if response.Code != http.StatusOK || response.Body.String() == "" {
			t.Fatalf("not now = %d %s", response.Code, response.Body.String())
		}
	}
	state := mustHome(t, handler, station.ID).GetAssistantProgramState()
	if state.SongDetailsOfferDismissedAt == nil || state.GetSongDetailsConsent() != nil {
		t.Fatalf("state = %+v %+v", state.SongDetailsOfferDismissedAt, state.GetSongDetailsConsent())
	}
	got := summary()
	if got.FillQuestion != nil || got.FillOffer == nil || got.FillOffer.Rows != 3 {
		t.Fatalf("after Not now: %+v %+v", got.FillQuestion, got.FillOffer)
	}
	scope := projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID,
		ProviderID: state.Key.PluginID, ProgramID: state.Key.ProgramID}
	if doc, err := handler.assistantLibraryStore().Read(scope); err != nil || len(doc.FillRequests) != 0 {
		t.Fatalf("a fill request after Not now: %v %v", doc.FillRequests, err)
	}
	// Team and settings' Learn them still grants, from the same offer.
	if code, result := postSongDetails(t, handler, station.ID, `{"request_id":"learn","enabled":true,"names":true,"learn":true}`); code != http.StatusOK ||
		songDetailsState(result) != workspace.SongDetailsOn {
		t.Fatalf("learn after Not now: %d %v", code, result)
	}

	// A Base that was asked already keeps no mark.
	change(func(state *workspace.AssistantProgramState) { state.SongDetailsOfferDismissedAt = nil })
	if response := postSongDetailsOffer(handler, station.ID, `{"request_id":"late"}`); response.Code != http.StatusOK {
		t.Fatalf("late = %d", response.Code)
	}
	if mustHome(t, handler, station.ID).GetAssistantProgramState().SongDetailsOfferDismissedAt != nil {
		t.Fatal("a Base with a consent was marked")
	}
	if other := postSongDetailsOffer(handler, "another", `{"request_id":"a"}`); other.Code != http.StatusNotFound {
		t.Fatalf("another Base = %d", other.Code)
	}
}

// The ranges line follows a finished fill: the host's own line, from what was
// read.
func TestLibraryFillQuestion_RangesFollowAFinishedFill(t *testing.T) {
	handler, store, station := fillHTTPHome(t)
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		var doc projectlibrary.Document
		if err := json.Unmarshal(state.ProjectLibrary, &doc); err != nil {
			return err
		}
		at := time.Now().UTC() // This receipt was created after the fixture's grant.
		for i := range doc.Entries {
			if len(doc.Entries[i].Observations) == 0 {
				continue
			}
			observed := &doc.Entries[i].Observations[0]
			observed.Facts = &projectlibrary.ObservedFacts{SongFacts: projectlibrary.SongFacts{TrackCount: 4 + 2*i, TempoBPM: 90 + float64(10*i)},
				ReadFrom: projectlibrary.FactsSource{File: "secret.rpp", Identity: "file:" + observed.RelativeFolder, Size: 10, ModifiedAt: observed.FileModifiedAt}}
		}
		doc.FillRequests = []projectlibrary.FillRequest{{SchemaVersion: 1, ID: "f", RequestKey: "owner:x", Boot: "b", StartedBy: projectlibrary.FillByOwner,
			Columns: []string{"track_count"}, Rows: 3, State: projectlibrary.FillCompleted, Counts: projectlibrary.FillCounts{Filled: 3},
			CreatedAt: at, StartedAt: &at, EndedAt: &at}}
		encoded, err := json.Marshal(doc)
		if err != nil {
			return err
		}
		state.ProjectLibrary = encoded
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	handler.GetAssistantLibrarySummary(response, assistantProgramRequest(http.MethodGet, "/library/summary", station.ID, ""))
	var got fillQuestionSummary
	if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil || got.FillQuestion != nil || got.FillRanges == "" {
		t.Fatalf("summary = %d %s", response.Code, response.Body.String())
	}
}
