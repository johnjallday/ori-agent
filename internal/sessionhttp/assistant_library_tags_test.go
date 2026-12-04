package sessionhttp

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/plugin"
	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// tagsHome is the three-song Home pinned to a card that declares Key and,
// with tags, the tags field Tags (home-songs-style).
func tagsHome(t *testing.T, tags bool) (*Handler, *workspace.Workspace, *[]plugin.InstalledPlugin) {
	t.Helper()
	handler, store, station := columnsHome(t, false)
	card := musicProjectCard()
	if tags {
		card.Fields = append(card.Fields, projecttemplates.ProjectCardField{ID: "tags", Label: "Tags", Kind: projecttemplates.ProjectCardFieldTags})
	}
	installed := pinProjectCardPackage(t, handler, store, station, card)
	return handler, station, installed
}

func tagsBulk(t *testing.T, handler *Handler, homeID, body string) (int, string) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.CommitAssistantLibraryBulkFields(response, assistantProgramRequest(http.MethodPost, "/library/projects/fields/bulk", homeID, body))
	return response.Code, response.Body.String()
}

func tagsList(t *testing.T, handler *Handler, homeID string) projectlibrary.SearchPage {
	t.Helper()
	response := httptest.NewRecorder()
	handler.SearchAssistantLibrary(response, assistantProgramRequest(http.MethodGet, "/library/projects?folder_sections=1&sort=name", homeID, ""))
	var page projectlibrary.SearchPage
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &page) != nil {
		t.Fatalf("list: %d %s", response.Code, response.Body)
	}
	return page
}

func rowTags(page projectlibrary.SearchPage, id string) []string {
	for _, row := range page.Rows {
		if row.ID == id {
			return row.Tags
		}
	}
	return []string{"missing"}
}

func TestLibraryTagsHTTP_AddRemoveShownAndOfferedOnTheOwnersList(t *testing.T) {
	handler, station, installed := tagsHome(t, true)
	code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":0}],"patch":{"tags":{"id":"tags","add":[" #hiphop ","melodic"]}},"idempotency_key":"tags-1"}`)
	if code != http.StatusOK || !strings.Contains(body, `"tags":["hiphop","melodic"]`) {
		t.Fatalf("add: %d %s", code, body)
	}
	code, body = tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"fast","if_fields_revision":0},{"entry_id":"unread","if_fields_revision":0}],"patch":{"tags":{"id":"tags","add":["HIPHOP"]}},"idempotency_key":"tags-2"}`)
	if code != http.StatusOK || strings.Count(body, `"tags":["hiphop"]`) != 2 {
		t.Fatalf("add to two: %d %s", code, body)
	}
	code, body = tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":1}],"patch":{"tags":{"id":"tags","remove":["Melodic"]}},"idempotency_key":"tags-3"}`)
	if code != http.StatusOK || !strings.Contains(body, `"tags":["hiphop"]`) {
		t.Fatalf("remove: %d %s", code, body)
	}
	page := tagsList(t, handler, station.ID)
	if !reflect.DeepEqual(rowTags(page, "slow"), []string{"hiphop"}) || !reflect.DeepEqual(rowTags(page, "fast"), []string{"hiphop"}) ||
		len(page.Tags) != 1 || page.Tags[0] != (projectlibrary.TagUse{Value: "hiphop", Count: 3}) {
		t.Fatalf("list: rows %+v tags %+v", page.Rows, page.Tags)
	}

	// Turned off: the tags leave the list and cannot be set; values stay.
	(*installed)[0].Enabled = false
	if page := tagsList(t, handler, station.ID); len(page.Tags) != 0 || len(rowTags(page, "fast")) != 0 {
		t.Fatalf("turned off: rows %+v tags %+v", page.Rows, page.Tags)
	}
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":2}],"patch":{"tags":{"id":"tags","add":["beat"]}},"idempotency_key":"tags-off"}`); code != http.StatusBadRequest {
		t.Fatalf("add while off: %d %s", code, body)
	}
	(*installed)[0].Enabled = true
	if page := tagsList(t, handler, station.ID); len(page.Tags) != 1 || !reflect.DeepEqual(rowTags(page, "slow"), []string{"hiphop"}) {
		t.Fatalf("back on: rows %+v tags %+v", page.Rows, page.Tags)
	}

	// Another id, a whole-map bulk edit, or the tags through the reviewed
	// Edit dialog, is refused.
	if code, _ := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":2}],"patch":{"tags":{"id":"key","add":["F"]}},"idempotency_key":"tags-key"}`); code != http.StatusBadRequest {
		t.Fatalf("a text field set through the tags: %d", code)
	}
	if code, _ := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":2}],"patch":{"extra":{"tags":["X"]}},"idempotency_key":"tags-extra"}`); code != http.StatusBadRequest {
		t.Fatalf("a whole-map bulk edit: %d", code)
	}
	state := station.GetAssistantProgramState()
	scope := projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID, ProviderID: state.Key.PluginID, ProgramID: state.Key.ProgramID}
	if _, _, err := handler.ownerFieldsPatch(scope, station, "slow", projectlibrary.FieldsPatch{
		Tags: &projectlibrary.TagsPatch{ID: "tags", Add: []string{"X"}}}); !errors.Is(err, projectlibrary.ErrConflict) {
		t.Fatalf("the Edit dialog set the tags: %v", err)
	}
}

// A Home whose card declares no tags field has none to set; other bulk edits
// work.
func TestLibraryTagsHTTP_AHomeWithoutTagsRefusesThem(t *testing.T) {
	handler, station, _ := tagsHome(t, false)
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":0}],"patch":{"tags":{"id":"tags","add":["hiphop"]}},"idempotency_key":"no-tags"}`); code != http.StatusBadRequest ||
		!strings.Contains(body, "no such field") {
		t.Fatalf("tags on a Home without them: %d %s", code, body)
	}
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":0}],"patch":{"status":"active"},"idempotency_key":"status"}`); code != http.StatusOK {
		t.Fatalf("status: %d %s", code, body)
	}
	if page := tagsList(t, handler, station.ID); page.Tags != nil {
		t.Fatalf("tags without a tags field: %+v", page.Tags)
	}
}
