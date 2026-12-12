package sessionhttp

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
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

// Removing a word songs hold (remove-used-tag): the refusal is the question,
// the owner's yes takes it off the songs and the list, and put_back is its
// Undo; a put_back may name more songs than other library actions carry.
func TestLibraryTagListHTTP_RemovingAUsedWordAsksAndUndoPutsItBack(t *testing.T) {
	handler, store, station := columnsHome(t, false)
	card := musicProjectCard()
	card.Fields = append(card.Fields, projecttemplates.ProjectCardField{ID: "tags", Label: "Tags", Kind: projecttemplates.ProjectCardFieldTags,
		TagKinds: &projecttemplates.ProjectCardTagKinds{{ID: "genre", Label: "Genre", Words: []string{"hiphop", "jazz"}}}})
	installed := pinProjectCardPackage(t, handler, store, station, card)
	homeID := station.ID
	if code, body := tagsBulk(t, handler, homeID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":0},{"entry_id":"fast","if_fields_revision":0}],"patch":{"tags":{"id":"tags","add":["jazz"]}},"idempotency_key":"seed"}`); code != http.StatusOK {
		t.Fatalf("seed: %d %s", code, body)
	}
	code, body := tagListEdit(t, handler, homeID, `{"action":"remove","value":"jazz","if_list_revision":0,"idempotency_key":"ask"}`)
	if code != http.StatusOK || !strings.Contains(body, `"refused":"in_use"`) || !strings.Contains(body, `"count":2`) ||
		!strings.Contains(body, `"untagged":2`) {
		t.Fatalf("question = %d %s", code, body)
	}
	// Turned off between the question and the press: refused, nothing written.
	(*installed)[0].Enabled = false
	if code, body := tagListEdit(t, handler, homeID, `{"action":"remove","value":"jazz","if_list_revision":0,"if_count":2,"idempotency_key":"off"}`); code != http.StatusBadRequest {
		t.Fatalf("press while off = %d %s", code, body)
	}
	(*installed)[0].Enabled = true
	if page := tagsList(t, handler, homeID); !reflect.DeepEqual(rowTags(page, "slow"), []string{"jazz"}) {
		t.Fatalf("after the refused press: %+v", page.Rows)
	}

	code, body = tagListEdit(t, handler, homeID, `{"action":"remove","value":"jazz","if_list_revision":0,"if_count":2,"idempotency_key":"take"}`)
	var took projectlibrary.TagListEditResult
	if code != http.StatusOK || json.Unmarshal([]byte(body), &took) != nil || took.Refused != "" || took.Count != 2 ||
		len(took.TakenFrom) != 2 || took.Kind != "genre" {
		t.Fatalf("take off = %d %s", code, body)
	}
	page := tagsList(t, handler, homeID)
	if len(rowTags(page, "slow")) != 0 || page.Untagged != 3 || len(page.TagList.Kinds[0].Words) != 1 {
		t.Fatalf("after: rows %+v untagged %d list %+v", page.Rows, page.Untagged, page.TagList)
	}

	// Undo, padded with songs no longer in the library past the 32 KB other
	// library actions are held to: the two get it back, the rest are passed by.
	songs := append([]projectlibrary.TagTakenFrom(nil), took.TakenFrom...)
	for i := 0; i < 600; i++ {
		songs = append(songs, projectlibrary.TagTakenFrom{EntryID: fmt.Sprintf("gone-%04d-%s", i, strings.Repeat("x", 30)), IfFieldsRevision: 2})
	}
	encoded, _ := json.Marshal(songs)
	request := `{"action":"put_back","value":"jazz","kind":"genre","if_list_revision":1,"taken_from":` + string(encoded) + `,"idempotency_key":"undo"}`
	if len(request) <= 32<<10 {
		t.Fatalf("the Undo body is only %d bytes", len(request))
	}
	code, body = tagListEdit(t, handler, homeID, request)
	if code != http.StatusOK || !strings.Contains(body, `"count":2`) {
		t.Fatalf("put back = %d %.300s", code, body)
	}
	if page := tagsList(t, handler, homeID); !reflect.DeepEqual(rowTags(page, "slow"), []string{"jazz"}) || page.Untagged != 1 {
		t.Fatalf("after Undo: rows %+v untagged %d", page.Rows, page.Untagged)
	}
	// Past the route's own bound: refused before anything is read.
	huge := `{"action":"put_back","value":"jazz","kind":"genre","if_list_revision":2,"taken_from":[],"idempotency_key":"` +
		strings.Repeat("k", maxTagListActionBytes) + `"}`
	if code, _ := tagListEdit(t, handler, homeID, huge); code != http.StatusBadRequest {
		t.Fatalf("a body past the bound = %d", code)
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
