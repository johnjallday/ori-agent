package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/filejanitor"
	"github.com/johnjallday/ori-agent/internal/homesheet"
	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/reviewedintegration"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

type fillPluginLister []plugin.InstalledPlugin

func (l fillPluginLister) List() ([]plugin.InstalledPlugin, error) { return l, nil }

// fillHTTPHome is a Home with four listed candidates (one left out), a details
// consent, an installed filler for its sheet and an assistant with no model.
func fillHTTPHome(t *testing.T) (*Handler, *workspace.InMemoryStore, *workspace.Workspace) {
	t.Helper()
	handler, store, station := songDetailsHome(t)
	seedReadingLibrary(t, store, station)
	saved := time.Now().UTC().Add(-time.Hour).Truncate(time.Second)
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		var doc projectlibrary.Document
		if err := json.Unmarshal(state.ProjectLibrary, &doc); err != nil {
			return err
		}
		for i := range doc.Entries {
			for j := range doc.Entries[i].Observations {
				doc.Entries[i].Observations[j].FileModifiedAt = saved
			}
		}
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
	if err := workspace.NewSongDetailsConsents(store).Grant(station.ID, "offer"); err != nil {
		t.Fatal(err)
	}
	entry, ok := reviewedintegration.Get("ori_reaper")
	if !ok {
		t.Fatal("no reviewed app plugin")
	}
	key := station.GetAssistantProgramState().Key.Normalize()
	home, err := handler.installedPluginLister.List() // The Home's own package stays installed.
	if err != nil {
		t.Fatal(err)
	}
	installed := append(fillPluginLister{}, home...)
	installed = append(installed, plugin.InstalledPlugin{Name: entry.PluginID, Enabled: true, WorkspaceSurfaces: &plugin.SurfaceContribution{
		Services: []plugin.ContributedService{{ID: "svc", Operations: []plugin.ContributedOperation{{ID: "sheet.fill", Policy: "read_only", MaxOutputBytes: 262144}}}},
		SheetFill: &plugin.SheetFillRef{SchemaVersion: 1, ServiceID: "svc", Operation: "sheet.fill", Formats: []string{"reaper"}, Skill: "fill-skill",
			Home: plugin.SheetFillHome{ProviderPluginID: key.PluginID, ProgramID: key.ProgramID, SheetSchemaVersion: 1}, Columns: []string{"track_count"}}}})
	handler.installedPluginLister = installed
	library := projectlibrary.NewStore(store).WithInstalledPlugins(installed).
		WithProviderEvidence(func(projectlibrary.Scope, *workspace.Workspace) bool { return true })
	sheet := &homesheet.Declaration{SchemaVersion: 1, Columns: []homesheet.Column{{ID: "track_count", Type: homesheet.TypeInteger, ConsentGroup: homesheet.GroupDetails}}}
	handler.fillRunner = projectlibrary.NewFillRunner(
		projectlibrary.NewRoots(library, nil, nil, filejanitor.RootGuards{HomeDir: t.TempDir()}), projectlibrary.FillHost{
			Sheet: func(projectlibrary.Scope) *homesheet.Declaration { return sheet },
			Team: func(projectlibrary.Scope) (projectlibrary.FillTeam, bool) {
				return projectlibrary.FillTeam{PluginID: entry.PluginID, BlueprintID: "b", Label: "App Assistant", Skills: []string{"fill-skill"}}, true
			},
			Assistant: func(string, projectlibrary.FillTeam) (string, string) { return "App Assistant", "" },
			Skill:     func(string, string) (string, bool) { return "Read.", true },
		})
	return handler, store, station
}

func postFill(handler *Handler, homeID, body string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	handler.FillAssistantLibrarySheet(response, assistantProgramRequest(http.MethodPost, "/library/fill", homeID, body))
	return response
}

func TestFillAssistantLibrarySheet_TheOwnerAsksAndSeesOneState(t *testing.T) {
	handler, store, station := fillHTTPHome(t)
	for _, body := range []string{``, `{}`, `{"request_id":" x"}`, `{"request_id":"a","rows":["b"]}`, `{"request_id":"` + strings.Repeat("a", 101) + `"}`} {
		if response := postFill(handler, station.ID, body); response.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", body, response.Code, response.Body.String())
		}
	}
	summaryBody := func() string {
		response := httptest.NewRecorder()
		handler.GetAssistantLibrarySummary(response, assistantProgramRequest(http.MethodGet, "/library/summary", station.ID, ""))
		return response.Body.String()
	}
	// Nothing asked yet: how many wait, and what the owner must do first.
	if body := summaryBody(); !strings.Contains(body, `"fill":{"unfilled":3,"reason":"no_model"}`) {
		t.Fatalf("summary = %s", body)
	}
	response := postFill(handler, station.ID, `{"request_id":"first"}`)
	var answer struct {
		Fill *projectlibrary.FillStatus `json:"fill"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil || response.Code != http.StatusOK || answer.Fill == nil ||
		answer.Fill.Request == nil || answer.Fill.Request.State != projectlibrary.FillNeedsOwner || answer.Fill.Reason != projectlibrary.FillNoModel ||
		answer.Fill.Request.StartedBy != projectlibrary.FillByOwner || answer.Fill.Request.Rows != 3 {
		t.Fatalf("answer = %d %s %v", response.Code, response.Body.String(), err)
	}
	// A retried request_id is the same request.
	again := postFill(handler, station.ID, `{"request_id":"first"}`)
	if doc, err := handler.assistantLibraryStore().Read(projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID,
		ProviderID: station.GetAssistantProgramState().Key.PluginID, ProgramID: station.GetAssistantProgramState().Key.ProgramID}); err != nil ||
		again.Code != http.StatusOK || len(doc.FillRequests) != 1 {
		t.Fatalf("replay: %d, %d receipts, %v", again.Code, len(doc.FillRequests), err)
	}
	for _, leak := range []string{"/private", "secret", ".rpp", "Kept"} {
		if strings.Contains(response.Body.String()+summaryBody(), leak) {
			t.Fatalf("the fill holds %q", leak)
		}
	}
	// Details off: refused, and the Home says nothing about fills.
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		now := time.Now().UTC()
		state.SongDetailsConsent.RevokedAt = &now
		ws.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if refused := postFill(handler, station.ID, `{"request_id":"second"}`); refused.Code != http.StatusConflict || !strings.Contains(refused.Body.String(), "fill_refused") {
		t.Fatalf("refused = %d %s", refused.Code, refused.Body.String())
	}
	if body := summaryBody(); strings.Contains(body, `"fill"`) {
		t.Fatalf("summary with details off = %s", body)
	}
	// Someone else's Home, or a server with no library, has no such route.
	if other := postFill(handler, "another", `{"request_id":"a"}`); other.Code != http.StatusNotFound {
		t.Fatalf("another Home = %d", other.Code)
	}
	handler.fillRunner = nil
	if none := postFill(handler, station.ID, `{"request_id":"a"}`); none.Code != http.StatusNotFound {
		t.Fatalf("no runner = %d", none.Code)
	}
}

// A Home that was never asked says how many songs a fill would be for, and its
// owner's answer there is the consent the folder agent's offer records.
func TestLibrarySongDetails_AHomeThatWasNeverAskedIsOfferedIt(t *testing.T) {
	handler, store, station := fillHTTPHome(t)
	consent := func() *workspace.SongDetailsConsent {
		return mustHome(t, handler, station.ID).GetAssistantProgramState().GetSongDetailsConsent()
	}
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
	summaryBody := func() string {
		response := httptest.NewRecorder()
		handler.GetAssistantLibrarySummary(response, assistantProgramRequest(http.MethodGet, "/library/summary", station.ID, ""))
		return response.Body.String()
	}
	const learn = `{"request_id":"learn","enabled":true,"names":true,"learn":true}`

	// Details on already: no offer, and the answer changes nothing.
	before := consent()
	if body := summaryBody(); strings.Contains(body, "fill_offer") {
		t.Fatalf("details on = %s", body)
	}
	if code, result := postSongDetails(t, handler, station.ID, learn); code != http.StatusOK || songDetailsState(result) != workspace.SongDetailsOn ||
		!consent().GrantedAt.Equal(before.GrantedAt) || consent().Scope != before.Scope {
		t.Fatalf("details on: %d %v %+v", code, result, consent())
	}
	// Switched off by its owner: no offer, and only the switch turns it on.
	change(func(state *workspace.AssistantProgramState) {
		now := time.Now().UTC()
		state.SongDetailsConsent.RevokedAt = &now
	})
	if body := summaryBody(); strings.Contains(body, "fill_offer") {
		t.Fatalf("switched off = %s", body)
	}
	if code, result := postSongDetails(t, handler, station.ID, learn); code != http.StatusConflict || result["reason"] != "song_details_off" ||
		songDetailsState(result) != workspace.SongDetailsOff || consent().RevokedAt == nil {
		t.Fatalf("switched off: %d %v", code, result)
	}

	// Never asked: offered, with a count and nothing else.
	change(func(state *workspace.AssistantProgramState) { state.SongDetailsConsent = nil })
	if body := summaryBody(); !strings.Contains(body, `"fill_offer":{"rows":3}`) || strings.Contains(body, `"fill":`) {
		t.Fatalf("never asked = %s", body)
	}
	// Anything but the whole answer grants nothing.
	for _, body := range []string{`{"request_id":"a","enabled":true,"learn":true}`, `{"request_id":"a","names":true,"learn":true}`, `{"request_id":"a","learn":true}`} {
		if code, result := postSongDetails(t, handler, station.ID, body); code != http.StatusBadRequest {
			t.Fatalf("%s: %d %v", body, code, result)
		}
	}
	for _, body := range []string{`{"request_id":"a","enabled":true,"names":true}`, `{"request_id":"a","enabled":true}`, `{"request_id":"a"}`} {
		if code, result := postSongDetails(t, handler, station.ID, body); code != http.StatusConflict || result["reason"] != "song_details_not_granted" {
			t.Fatalf("%s: %d %v", body, code, result)
		}
	}
	// A fill is refused until it is answered.
	if refused := postFill(handler, station.ID, `{"request_id":"early"}`); refused.Code != http.StatusConflict {
		t.Fatalf("a fill with no answer = %d", refused.Code)
	}
	runner := handler.fillRunner
	handler.fillRunner = nil
	if code, _ := postSongDetails(t, handler, station.ID, learn); code != http.StatusConflict {
		t.Fatalf("nothing can fill this Home: %d", code)
	}
	handler.fillRunner = runner
	change(func(state *workspace.AssistantProgramState) { state.PluginAvailable = false })
	if body := summaryBody(); strings.Contains(body, "fill_offer") {
		t.Fatalf("read-only = %s", body)
	}
	if code, _ := postSongDetails(t, handler, station.ID, learn); code != http.StatusConflict {
		t.Fatalf("read-only: %d", code)
	}
	change(func(state *workspace.AssistantProgramState) { state.PluginAvailable = true })
	if consent() != nil {
		t.Fatalf("a refused answer wrote %+v", consent())
	}

	// The answer, and the same answer again.
	for range 2 {
		if code, result := postSongDetails(t, handler, station.ID, learn); code != http.StatusOK || songDetailsState(result) != workspace.SongDetailsOn || !songDetailsNames(result) {
			t.Fatalf("learn: %d %v", code, result)
		}
	}
	if given := consent(); !given.CoversNames() || given.Source != workspace.SongDetailsConsentLearnSongs || given.OfferID != "home" || given.NeedsReaderNotice() {
		t.Fatalf("consent = %+v", given)
	}
	if body := summaryBody(); strings.Contains(body, "fill_offer") || !strings.Contains(body, `"fill":{"unfilled":3`) {
		t.Fatalf("answered = %s", body)
	}
	if postFill(handler, station.ID, `{"request_id":"after"}`).Code != http.StatusOK {
		t.Fatal("a fill after the answer was refused")
	}
}

// A Home whose pinned package is not installed, or declares no sheet, has none.
func TestHomeSheet_IsThePinnedPackagesOnly(t *testing.T) {
	handler, _, station := fillHTTPHome(t)
	key := station.GetAssistantProgramState().Key.Normalize()
	scope := projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}
	if handler.HomeDeclaresSheet(scope) || handler.HomeSheet(projectlibrary.Scope{HomeID: "another"}) != nil || (*Handler)(nil).HomeSheet(scope) != nil {
		t.Fatal("a sheet with no pinned package that declares one")
	}
}

func TestProviderUpgradeProjectSheetAddition_SaysWhatItAddsAndThatItReadsNothing(t *testing.T) {
	if got := providerUpgradeProjectSheetAddition(" Songs "); got != "Adds the details of your songs that this Home's manager can ask an app's plugin to fill in. This update reads nothing." {
		t.Fatal(got)
	}
	if got := providerUpgradeProjectSheetAddition(" "); !strings.Contains(got, "your projects") {
		t.Fatal(got)
	}
}
