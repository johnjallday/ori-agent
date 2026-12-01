package sessionhttp

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// seedReadingLibrary gives the Home one listed fed folder with a confirmed
// ruling that leaves Templates out and a waiting suggestion for Backups.
func seedReadingLibrary(t *testing.T, store *workspace.InMemoryStore, station *workspace.Workspace) {
	t.Helper()
	if err := store.Update(station.ID, func(ws *workspace.Workspace) error {
		state := ws.GetAssistantProgramState()
		var doc projectlibrary.Document
		if err := json.Unmarshal(state.ProjectLibrary, &doc); err != nil {
			return err
		}
		at := time.Now().UTC()
		finished := at
		doc.Roots = append(doc.Roots, projectlibrary.Root{ID: "root", Path: "/private/secret/Collection", FileIdentity: "id",
			Revision: 1, ApprovedAt: at})
		doc.Scans = append(doc.Scans, projectlibrary.Scan{ID: "scan", RootID: "root", RootRevision: 1,
			RootDigest: strings.Repeat("a", 64), ResultDigest: strings.Repeat("b", 64), Status: "complete", StartedAt: at, FinishedAt: &finished})
		for _, folder := range []string{"Kept", "Templates", "Backups/One", "Backups/Two"} {
			doc.Entries = append(doc.Entries, projectlibrary.Entry{ID: "entry-" + folder, Revision: 1,
				Observations: []projectlibrary.Observation{{RootID: "root", RelativeFolder: folder, FileIdentity: "f-" + folder,
					Format: "reaper", Alternates: []string{"secret.rpp"}, ScanID: "scan", ScannedAt: at, Availability: "available"}}})
		}
		doc.Readings = []projectlibrary.FolderReading{{SchemaVersion: 1, RootID: "root", Revision: 1,
			Rulings: []projectlibrary.Ruling{{Branch: "Templates", Verdict: projectlibrary.VerdictLeftOut,
				Reason: projectlibrary.ReasonTemplate, SuggestedBy: "Guide", ConfirmedAt: at}},
			Suggestion: &projectlibrary.ReadingSuggestion{ID: "suggestion", AgentInstanceID: "i", AgentName: "Guide", CreatedAt: at,
				Rulings: []projectlibrary.SuggestedRuling{{Branch: "Backups", Verdict: projectlibrary.VerdictLeftOut,
					Reason: projectlibrary.ReasonBackup, Fingerprint: strings.Repeat("c", 64)}}}}}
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
}

func getReadings(t *testing.T, handler *Handler, homeID, query string) (int, projectlibrary.ReadingsView, string) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.GetAssistantLibraryReadings(response, assistantProgramRequest(http.MethodGet, "/library/readings"+query, homeID, ""))
	var view projectlibrary.ReadingsView
	if response.Code == http.StatusOK {
		if err := json.Unmarshal(response.Body.Bytes(), &view); err != nil {
			t.Fatal(err)
		}
	}
	return response.Code, view, response.Body.String()
}

func TestAssistantLibraryReadings_OwnerSeesPutsBackClearsAndNeverAPath(t *testing.T) {
	handler, store, station := songDetailsHome(t)
	if code, view, _ := getReadings(t, handler, station.ID, ""); code != http.StatusOK || len(view.Folders) != 0 {
		t.Fatalf("a Home with no reading: %d %+v", code, view)
	}
	seedReadingLibrary(t, store, station)
	code, view, body := getReadings(t, handler, station.ID, "")
	if code != http.StatusOK || view.LeftOutTotal != 1 || len(view.Folders) != 1 || len(view.Folders[0].LeftOut) != 1 ||
		view.Folders[0].LeftOut[0].Name != "Templates" || view.Folders[0].LeftOut[0].Reason != projectlibrary.ReasonTemplate ||
		view.Folders[0].Suggestion == nil || !view.Folders[0].Suggestion.Rulings[0].OutOfDate {
		t.Fatalf("readings: %d %s", code, body)
	}
	for _, leak := range []string{"/private", "secret", ".rpp", "entry-"} {
		if strings.Contains(body, leak) {
			t.Fatalf("the readings hold %q: %s", leak, body)
		}
	}
	summary := httptest.NewRecorder()
	handler.GetAssistantLibrarySummary(summary, assistantProgramRequest(http.MethodGet, "/library/summary", station.ID, ""))
	if !strings.Contains(summary.Body.String(), `"reading":{"waiting":1,"left_out":1}`) {
		t.Fatalf("summary: %s", summary.Body.String())
	}
	// The left-out folder is not on the shelf, nor reachable by its ID.
	if handler.libraryEntryExists(httptest.NewRecorder(), libraryScopeOf(station), "entry-Templates") ||
		!handler.libraryEntryExists(httptest.NewRecorder(), libraryScopeOf(station), "entry-Kept") {
		t.Fatal("a left-out folder is reachable, or a kept one is not")
	}
	if code, _, _ := getReadings(t, handler, station.ID, "?path=/private"); code != http.StatusBadRequest {
		t.Fatalf("a query was accepted: %d", code)
	}
	templates := view.Folders[0].LeftOut[0].ID
	for name, request := range map[string]string{
		"a path":        `{"id":"Templates","idempotency_key":"k1"}`,
		"an invented":   `{"id":"o_000000000000","idempotency_key":"k2"}`,
		"a kept folder": `{"id":"` + view.Folders[0].Suggestion.Rulings[0].ID + `","idempotency_key":"k3"}`,
	} {
		if code, _ := libraryAction(t, handler.PutBackAssistantLibraryReading, station.ID, "root", request); code != http.StatusConflict {
			t.Errorf("put back of %s: %d", name, code)
		}
	}
	if code, _ := libraryAction(t, handler.PutBackAssistantLibraryReading, station.ID, "root", `{"id":"x","idempotency_key":"k","path":"/a"}`); code != http.StatusBadRequest {
		t.Fatalf("an unknown field was accepted: %d", code)
	}
	if code, _ := libraryAction(t, handler.PutBackAssistantLibraryReading, station.ID, "nowhere", `{"id":"`+templates+`","idempotency_key":"k4"}`); code != http.StatusNotFound {
		t.Fatalf("another folder's: %d", code)
	}
	body = `{"id":"` + templates + `","idempotency_key":"put"}`
	if code, result := libraryAction(t, handler.PutBackAssistantLibraryReading, station.ID, "root", body); code != http.StatusOK || result["replay"] != false {
		t.Fatalf("put back: %d %+v", code, result)
	}
	if code, result := libraryAction(t, handler.PutBackAssistantLibraryReading, station.ID, "root", body); code != http.StatusOK || result["replay"] != true {
		t.Fatalf("replayed put back: %d %+v", code, result)
	}
	if !handler.libraryEntryExists(httptest.NewRecorder(), libraryScopeOf(station), "entry-Templates") {
		t.Fatal("a put-back folder is still left out")
	}
	confirm := `{"suggestion_id":"suggestion","ruling_ids":["` + view.Folders[0].Suggestion.Rulings[0].ID + `"],"idempotency_key":"c1","confirm":true}`
	if code, _ := libraryAction(t, handler.ConfirmAssistantLibraryReading, station.ID, "root", strings.Replace(confirm, `,"confirm":true`, "", 1)); code != http.StatusBadRequest {
		t.Fatalf("an unconfirmed confirm: %d", code)
	}
	code, result := libraryAction(t, handler.ConfirmAssistantLibraryReading, station.ID, "root", confirm)
	if code != http.StatusOK || result["applied"] != float64(0) || result["out_of_date"] != float64(1) {
		t.Fatalf("confirm of a moved branch: %d %+v", code, result)
	}
	if code, _ := libraryAction(t, handler.ClearAssistantLibraryReading, station.ID, "root", `{"idempotency_key":"x1"}`); code != http.StatusBadRequest {
		t.Fatalf("an unconfirmed clear: %d", code)
	}
	if code, _ := libraryAction(t, handler.ClearAssistantLibraryReading, station.ID, "root", `{"idempotency_key":"x2","confirm":true}`); code != http.StatusOK {
		t.Fatalf("clear: %d", code)
	}
	if code, view, _ := getReadings(t, handler, station.ID, ""); code != http.StatusOK || view.LeftOutTotal != 0 || !view.Folders[0].Cleared {
		t.Fatalf("after clear: %d %+v", code, view)
	}
	handler.currentUserID = func(context.Context) (string, error) { return "someone-else", nil }
	if code, _, body := getReadings(t, handler, station.ID, ""); code == http.StatusOK {
		t.Fatalf("another owner read it: %s", body)
	}
}

func libraryScopeOf(station *workspace.Workspace) projectlibrary.Scope {
	key := station.GetAssistantProgramState().Key
	return projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID, ProviderID: key.PluginID, ProgramID: key.ProgramID}
}
