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
