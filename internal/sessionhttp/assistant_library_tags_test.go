package sessionhttp

import (
	"context"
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

type tagRoundAnswer struct {
	projectlibrary.TagRound
	Sitting  string `json:"sitting"`
	ReadOnly bool   `json:"read_only"`
}

func tagRound(t *testing.T, handler *Handler, homeID, query string) (int, tagRoundAnswer, string) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.GetAssistantLibraryTagRound(response, assistantProgramRequest(http.MethodGet, "/library/tags/round"+query, homeID, ""))
	var answer tagRoundAnswer
	_ = json.Unmarshal(response.Body.Bytes(), &answer)
	return response.Code, answer, response.Body.String()
}

// The tagging round (home-songs-tagging): read over the whole Home, saved by
// one per-song press of the tag write, passes taken back by "again"; none of
// it on a Home without tags or with its package turned off.
func TestLibraryTagRoundHTTP_AskIsOwnerOnlyAndCannotSupplyReferenceData(t *testing.T) {
	h, station, installed := tagsHome(t, true)
	calls := 0
	h.SetLibraryTagAsker(func(_ context.Context, scope projectlibrary.Scope, ask projectlibrary.TagAsk) (projectlibrary.TagAnswer, error) {
		calls++
		if scope.HomeID != station.ID || ask.TimeZone != "UTC" || !ask.NewFirst || ask.Sitting.IsZero() || len(ask.Rows) != 1 {
			t.Fatalf("wrong sitting: %+v %+v", scope, ask)
		}
		return projectlibrary.TagAnswer{}, projectlibrary.ErrNoManagerModel
	})
	if _, _, body := tagRound(t, h, station.ID, "?sitting=new"); strings.Contains(body, `"lead"`) || calls != 0 {
		t.Fatal("reading the unstaffed round offered or started an ask")
	}
	post := func(body string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		h.AskAssistantLibraryTags(response, assistantProgramRequest(http.MethodPost, "/library/tags/round/ask?sitting=2026-01-01T00:00:00Z&time_zone=UTC&first=new", station.ID, body))
		return response
	}
	const body = `{"lead":"Rowan","rows":[{"id":"fast","entry_revision":1,"fields_revision":0}]}`
	if res := post(body); res.Code != http.StatusConflict || !strings.Contains(res.Body.String(), "no_model") || calls != 1 {
		t.Fatalf("no model: %d %s", res.Code, res.Body.String())
	}
	if res := post(`{"rows":[{"id":"fast","tags":["word"]}]}`); res.Code != http.StatusBadRequest || calls != 1 {
		t.Fatalf("took tags from request: %d", res.Code)
	}
	(*installed)[0].Enabled = false
	if res := post(body); res.Code != http.StatusConflict || calls != 1 {
		t.Fatal("disabled package reached the runner")
	}
	h.currentUserID = func(context.Context) (string, error) { return "elsewhere", nil }
	if res := post(body); res.Code != http.StatusNotFound || calls != 1 {
		t.Fatal("foreign owner reached the round")
	}
}

func TestLibraryTagRoundHTTP_ReadSavePassAndAgain(t *testing.T) {
	handler, station, installed := tagsHome(t, true)
	code, round, body := tagRound(t, handler, station.ID, "?time_zone=UTC&sitting=new")
	sitting := round.Sitting
	if sitting == "" {
		t.Fatal("server didn't issue a sitting boundary")
	}
	if code != http.StatusOK || round.Left != 3 || round.Batch == nil || len(round.Batch.Rows) != 3 || round.ReadOnly {
		t.Fatalf("round: %d %s", code, body)
	}
	if strings.Contains(body, "tags_passed_at") || strings.Contains(body, "/") && strings.Contains(body, `"path"`) {
		t.Fatalf("the round names a path or the stored pass: %s", body)
	}
	// One press: one song gets a tag, the others are passed.
	code, body = tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":0,"tags":{"id":"tags","add":["ambient"]}},`+
			`{"entry_id":"fast","if_fields_revision":0,"pass":true},{"entry_id":"unread","if_fields_revision":0,"pass":true}],`+
			`"idempotency_key":"round-1"}`)
	if code != http.StatusOK || strings.Count(body, `"tags_passed":true`) != 2 || !strings.Contains(body, `"tags":["ambient"]`) {
		t.Fatalf("press: %d %s", code, body)
	}
	page := tagsList(t, handler, station.ID)
	if page.Untagged != 2 || !reflect.DeepEqual(rowTags(page, "slow"), []string{"ambient"}) {
		t.Fatalf("list after the press: untagged %d rows %+v", page.Untagged, page.Rows)
	}
	if _, round, _ = tagRound(t, handler, station.ID, "?sitting="+sitting); round.Left != 0 || round.Passed != 2 || round.Batch != nil {
		t.Fatalf("all done: %+v", round)
	}
	if code, round, _ = tagRound(t, handler, station.ID, "?sitting=new"); code != http.StatusOK || round.Left != 2 || round.Passed != 0 || round.Batch == nil || !round.Batch.Rows[0].TagsPassed {
		t.Fatalf("new sitting should read the passes, not clear them: %+v", round)
	}
	for _, query := range []string{"?sitting=", "?sitting=tomorrow", "?sitting=new&sitting=new", "?sitting=9999-12-31T23:59:59Z"} {
		if code, _, _ = tagRound(t, handler, station.ID, query); code != http.StatusBadRequest {
			t.Fatalf("%s: %d", query, code)
		}
	}
	// Legacy clients can still explicitly reset their passes.
	response := httptest.NewRecorder()
	handler.AgainAssistantLibraryTagRound(response, assistantProgramRequest(http.MethodPost, "/library/tags/round/again", station.ID,
		`{"idempotency_key":"again-1"}`))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"cleared":2`) {
		t.Fatalf("again: %d %s", response.Code, response.Body)
	}
	if page := tagsList(t, handler, station.ID); page.Untagged != 2 {
		t.Fatalf("again: untagged %d", page.Untagged)
	}

	// Refusals: another field id on a song, an unknown query, a Home whose
	// package is turned off.
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"fast","if_fields_revision":0,"tags":{"id":"key","add":["F"]}}],"idempotency_key":"round-key"}`); code != http.StatusBadRequest {
		t.Fatalf("another field: %d %s", code, body)
	}
	if code, _, _ := tagRound(t, handler, station.ID, "?heading=x"); code != http.StatusBadRequest {
		t.Fatalf("unknown query: %d", code)
	}
	(*installed)[0].Enabled = false
	if code, _, _ := tagRound(t, handler, station.ID, ""); code != http.StatusConflict {
		t.Fatalf("turned off: %d", code)
	}
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"fast","if_fields_revision":0,"pass":true}],"idempotency_key":"round-off"}`); code != http.StatusBadRequest {
		t.Fatalf("pass while off: %d %s", code, body)
	}
	if page := tagsList(t, handler, station.ID); page.Untagged != 0 {
		t.Fatalf("turned off: untagged %d", page.Untagged)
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
	if page := tagsList(t, handler, station.ID); page.Tags != nil || page.Untagged != 0 {
		t.Fatalf("tags without a tags field: %+v %d", page.Tags, page.Untagged)
	}
	if code, _, _ := tagRound(t, handler, station.ID, ""); code != http.StatusConflict {
		t.Fatalf("a round without tags: %d", code)
	}
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":1,"pass":true}],"idempotency_key":"no-tags-pass"}`); code != http.StatusBadRequest {
		t.Fatalf("a pass without tags: %d %s", code, body)
	}
}

func TestLibraryTagRoundHTTP_ListedReviewCarriesTheSameScopeToTheManager(t *testing.T) {
	h, station, _ := tagsHome(t, true)
	calls := 0
	h.SetLibraryTagAsker(func(_ context.Context, scope projectlibrary.Scope, ask projectlibrary.TagAsk) (projectlibrary.TagAnswer, error) {
		calls++
		if !ask.Listed || ask.NewFirst || scope.HomeID != station.ID || ask.Sitting.IsZero() {
			t.Fatalf("lost the linked library scope: %+v", ask)
		}
		return projectlibrary.TagAnswer{}, projectlibrary.ErrNoManagerModel
	})
	code, round, body := tagRound(t, h, station.ID, "?sitting=new&first=listed")
	if code != http.StatusOK || round.Sitting == "" || calls != 0 {
		t.Fatalf("read should not make a model call: %d %s", code, body)
	}
	for _, invalid := range []string{"?first=listed&first=new", "?first=other"} {
		if code, _, _ := tagRound(t, h, station.ID, invalid); code != http.StatusBadRequest {
			t.Fatalf("%s: %d", invalid, code)
		}
	}
	response := httptest.NewRecorder()
	h.AskAssistantLibraryTags(response, assistantProgramRequest(http.MethodPost, "/library/tags/round/ask?first=listed&sitting="+round.Sitting, station.ID, `{"lead":"Rowan","rows":[{"id":"fast","entry_revision":1,"fields_revision":0}]}`))
	if response.Code != http.StatusConflict || calls != 1 {
		t.Fatalf("listed ask: %d %s", response.Code, response.Body)
	}
}

func TestLibraryTagsHTTP_OnlyTheMusicSongBrowserGetsSuggestions(t *testing.T) {
	h, store, home := musicBaseWithSongs(t)
	card := musicProjectCard()
	card.Fields = append(card.Fields, projecttemplates.ProjectCardField{ID: "tags", Label: "Tags", Kind: projecttemplates.ProjectCardFieldTags})
	pinProjectCardPackage(t, h, store, home, card)
	code, body := tagsBulk(t, h, home.ID, `{"entries":[{"entry_id":"gone","if_fields_revision":0}],"patch":{"tags":{"id":"tags","add":["alpha"]}},"idempotency_key":"seed-alpha"}`)
	if code != http.StatusOK {
		t.Fatalf("fixture: %d %s", code, body)
	}
	if page := tagsList(t, h, home.ID); page.TagReview != nil {
		t.Fatal("owner picker should not compute suggestions")
	}
	read := func(options string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		h.SearchAssistantLibrary(response, assistantProgramRequest(http.MethodGet, "/library/projects?"+options, home.ID, ""))
		return response
	}
	r := read("folder_sections=1&tag_review=1&view=suggested")
	var page projectlibrary.SearchPage
	if r.Code != http.StatusOK || json.Unmarshal(r.Body.Bytes(), &page) != nil || page.TagReview == nil || page.TagReview.Suggested != 1 || page.TagReview.All != 3 || page.Untagged != 2 || len(page.Rows) != 1 || page.Rows[0].ID != "alpha" || !reflect.DeepEqual(page.Rows[0].SuggestedTags, []string{"alpha"}) {
		t.Fatalf("music browser: %d %s", r.Code, r.Body)
	}
	for _, invalid := range []string{"tag_review=1", "folder_sections=1&tag_review=0", "folder_sections=1&tag_review=1&tag_review=1"} {
		if r := read(invalid); r.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", invalid, r.Code, r.Body)
		}
	}
}
