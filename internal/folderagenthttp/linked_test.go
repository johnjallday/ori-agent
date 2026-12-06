package folderagenthttp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/folderagent"
)

const linkedBase = "/api/personal-assistant/folder-agent"

func linkedMux(t *testing.T) (*http.ServeMux, *folderagent.Store) {
	t.Helper()
	dir := t.TempDir()
	store := folderagent.NewStore(func(string) (string, error) { return dir, nil })
	service := folderagent.NewService(folderagent.Deps{Store: store,
		LinkedLead:   func(string, string) (string, string, bool) { return "Studio Manager", "Studio", true },
		LinkedFolder: func(string, string, string) (string, string, bool) { return dir, "1:1", true }})
	mux := http.NewServeMux()
	New(service, func(context.Context) (string, error) { return "u1", nil }).RegisterLinked(mux, linkedBase)
	return mux, store
}

func serve(mux *http.ServeMux, method, path, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
	return rec
}

func TestLinkedRoutes_ServeOnlyTheLinkedRecordAndItsOwnActions(t *testing.T) {
	mux, store := linkedMux(t)
	if err := store.Create(&folderagent.Record{WorkspaceID: "ws-1", Link: "night", LinkWitness: "1:1", OwnerUserID: "u1",
		AgentName: "Studio Manager", FolderName: "Night Drive", State: folderagent.StateLooking}); err != nil {
		t.Fatal(err)
	}
	links := linkedBase + "/ws-1/links"
	if rec := serve(mux, http.MethodGet, links, ""); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"link":"night"`) {
		t.Fatalf("list: %d %s", rec.Code, rec.Body)
	}
	if rec := serve(mux, http.MethodGet, links+"/night", ""); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"folder_name":"Night Drive"`) {
		t.Fatalf("get: %d %s", rec.Code, rec.Body)
	}
	if rec := serve(mux, http.MethodGet, links+"/elsewhere", ""); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"folder_agent":null`) {
		t.Fatalf("unknown link: %d %s", rec.Code, rec.Body)
	}
	// The linked key never reaches the workspace's own record: keep on a look
	// in progress is the record's own refusal, not a 404.
	if rec := serve(mux, http.MethodPost, links+"/night/keep", ""); rec.Code != http.StatusConflict {
		t.Fatalf("keep: %d %s", rec.Code, rec.Body)
	}
	// Look around on an older link is a press on Ori's own page only.
	foreign := httptest.NewRequest(http.MethodPost, "http://localhost"+links+"/older/look", strings.NewReader("{}"))
	foreign.Header.Set("Origin", "https://other.example")
	refused := httptest.NewRecorder()
	mux.ServeHTTP(refused, foreign)
	if refused.Code != http.StatusForbidden {
		t.Fatalf("foreign look around: %d %s", refused.Code, refused.Body)
	}
	// From Ori's own page the press passes the guard and reaches the service,
	// which starts nothing more for a link that already has a report (this
	// service has no tickets, so it answers unavailable before that).
	local := httptest.NewRequest(http.MethodPost, "http://localhost"+links+"/night/look", strings.NewReader("{}"))
	local.Header.Set("Origin", "http://localhost")
	answered := httptest.NewRecorder()
	mux.ServeHTTP(answered, local)
	if answered.Code == http.StatusForbidden || answered.Code == http.StatusOK {
		t.Fatalf("local look around: %d %s", answered.Code, answered.Body)
	}
	// A place of its own is refused for a look in progress, by the service.
	if rec := serve(mux, http.MethodPost, links+"/night/place", ""); rec.Code != http.StatusConflict {
		t.Fatalf("place: %d %s", rec.Code, rec.Body)
	}
	for _, action := range []string{"premise", "goal", "songs", "start-next", "chat/seen", "documents-draft/save", "organization-filing"} {
		if rec := serve(mux, http.MethodPost, links+"/night/"+action, `{}`); rec.Code != http.StatusNotFound {
			t.Fatalf("%s under /links: %d", action, rec.Code)
		}
	}
}

// The one press and the plan after it travel as fields of the become and plan
// requests. Both reach the service, which refuses them for a look in progress
// in its own words: neither is a malformed request, and neither changes
// anything.
func TestLinkedRoutes_TheOnePressAndThePlanAfterItReachTheService(t *testing.T) {
	mux, store := linkedMux(t)
	if err := store.Create(&folderagent.Record{WorkspaceID: "ws-1", Link: "night", LinkWitness: "1:1", OwnerUserID: "u1",
		AgentName: "Studio Manager", FolderName: "Night Drive", State: folderagent.StateLooking}); err != nil {
		t.Fatal(err)
	}
	night := linkedBase + "/ws-1/links/night"
	after := serve(mux, http.MethodPost, night+"/plan", `{"after":true,"rename":true,"selected":["group"],"hire_edits":{}}`)
	if after.Code != http.StatusConflict || !strings.Contains(after.Body.String(), "The report has moved on") {
		t.Fatalf("plan after: %d %s", after.Code, after.Body)
	}
	press := httptest.NewRequest(http.MethodPost, "http://localhost"+night+"/become",
		strings.NewReader(`{"rename":true,"then":{"plan_digest":"d","selected":["group"],"hire_faces":{"k":""},"hire_edits":{}}}`))
	press.Header.Set("Origin", "http://localhost")
	answered := httptest.NewRecorder()
	mux.ServeHTTP(answered, press)
	if answered.Code == http.StatusBadRequest || answered.Code == http.StatusOK || answered.Code == http.StatusForbidden {
		t.Fatalf("one press: %d %s", answered.Code, answered.Body)
	}
	if rec, err := store.ReadAt(folderagent.RecordKey{WorkspaceID: "ws-1", Link: "night"}); err != nil || rec.State != folderagent.StateLooking {
		t.Fatalf("linked record after the refusals: %+v %v", rec, err)
	}
	// A field neither request knows is still a malformed request.
	if rec := serve(mux, http.MethodPost, night+"/plan", `{"after":true,"path":"/tmp"}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown plan field: %d %s", rec.Code, rec.Body)
	}
}
