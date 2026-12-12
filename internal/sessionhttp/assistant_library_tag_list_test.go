package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/projecttemplates"
)

// The Base's list of tag words by kind over HTTP (tags-by-kind): carried on
// the owner's list read, changed only through Edit list's own route, and a
// change from a page that read an older list is refused.

func kindsHome(t *testing.T) (*Handler, string) {
	t.Helper()
	handler, store, station := columnsHome(t, false)
	card := musicProjectCard()
	card.Fields = append(card.Fields, projecttemplates.ProjectCardField{ID: "tags", Label: "Tags", Kind: projecttemplates.ProjectCardFieldTags,
		TagKinds: &projecttemplates.ProjectCardTagKinds{
			{ID: "genre", Label: "Genre", Words: []string{"hiphop", "jazz"}},
			{ID: "mood", Label: "Mood", Words: []string{"dark"}},
		}})
	pinProjectCardPackage(t, handler, store, station, card)
	return handler, station.ID
}

func tagListEdit(t *testing.T, handler *Handler, homeID, body string) (int, string) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.EditAssistantLibraryTagList(response, assistantProgramRequest(http.MethodPost, "/library/tags/list", homeID, body))
	return response.Code, response.Body.String()
}

func TestLibraryTagListHTTP_ReadEditAndAStalePage(t *testing.T) {
	handler, homeID := kindsHome(t)
	page := tagsList(t, handler, homeID)
	if page.TagList == nil || len(page.TagList.Kinds) != 2 || page.TagList.Kinds[0].Label != "Genre" || page.TagList.Revision != 0 {
		t.Fatalf("owner's list read carries %+v", page.TagList)
	}
	code, body := tagListEdit(t, handler, homeID,
		`{"action":"add","value":"#Drill","kind":"genre","if_list_revision":0,"idempotency_key":"k1"}`)
	var result projectlibrary.TagListEditResult
	if code != http.StatusOK || json.Unmarshal([]byte(body), &result) != nil || result.Value != "Drill" ||
		result.List == nil || result.List.Revision != 1 || len(result.List.Kinds[0].Words) != 3 {
		t.Fatalf("add = %d %s", code, body)
	}
	// A refusal is an answer, not an error.
	code, body = tagListEdit(t, handler, homeID,
		`{"action":"add","value":"dark","kind":"genre","if_list_revision":1,"idempotency_key":"k2"}`)
	if code != http.StatusOK || !strings.Contains(body, `"refused":"elsewhere"`) || !strings.Contains(body, `"kind":"mood"`) {
		t.Fatalf("add elsewhere = %d %s", code, body)
	}
	// Another tab read revision 0: refused, nothing merged (R29).
	code, body = tagListEdit(t, handler, homeID,
		`{"action":"remove","value":"jazz","if_list_revision":0,"idempotency_key":"k3"}`)
	if code != http.StatusConflict || !strings.Contains(body, `"reason":"tag_list_changed"`) {
		t.Fatalf("stale = %d %s", code, body)
	}
	if after := tagsList(t, handler, homeID); after.TagList.Revision != 1 || len(after.TagList.Kinds[0].Words) != 3 {
		t.Fatalf("after the stale edit: %+v", after.TagList)
	}
	// Strict body: an unknown key is refused.
	if code, body := tagListEdit(t, handler, homeID,
		`{"action":"remove","value":"jazz","if_list_revision":1,"idempotency_key":"k4","songs":["a"]}`); code != http.StatusBadRequest {
		t.Fatalf("an unknown key = %d %s", code, body)
	}
}

func TestLibraryTagListHTTP_ABaseWithoutKindsHasNoList(t *testing.T) {
	handler, station, _ := tagsHome(t, true)
	if page := tagsList(t, handler, station.ID); page.TagList != nil {
		t.Fatalf("a card without kinds carries a list: %+v", page.TagList)
	}
	if code, body := tagListEdit(t, handler, station.ID,
		`{"action":"add","value":"drill","kind":"genre","if_list_revision":0,"idempotency_key":"k1"}`); code != http.StatusBadRequest {
		t.Fatalf("edit without kinds = %d %s", code, body)
	}
	// A "+" word needs kinds too.
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"x","if_fields_revision":0}],"patch":{"tags":{"id":"tags","add":["drill"]}},"list_add":[{"value":"drill","kind":"genre"}],"idempotency_key":"k2"}`); code != http.StatusBadRequest {
		t.Fatalf("list_add without kinds = %d %s", code, body)
	}
}
