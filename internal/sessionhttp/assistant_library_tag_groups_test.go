package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// home-songs-style 3.0: the owner's list groups by the Home's tags when its
// words declare them; otherwise, or with the package turned off, it cannot.
func TestLibraryTagGroupsHTTP_GroupByTheDeclaredTags(t *testing.T) {
	handler, station, installed := tagsHome(t, true)
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"slow","if_fields_revision":0},{"entry_id":"fast","if_fields_revision":0}],"patch":{"tags":{"id":"tags","add":["hiphop"]}},"idempotency_key":"tg-1"}`); code != http.StatusOK {
		t.Fatalf("add: %d %s", code, body)
	}
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"fast","if_fields_revision":1}],"patch":{"tags":{"id":"tags","add":["beat"]}},"idempotency_key":"tg-2"}`); code != http.StatusOK {
		t.Fatalf("add beat: %d %s", code, body)
	}
	search := func(query string) (int, projectlibrary.SearchPage) {
		t.Helper()
		response := httptest.NewRecorder()
		handler.SearchAssistantLibrary(response, assistantProgramRequest(http.MethodGet, "/library/projects?"+query, station.ID, ""))
		var page projectlibrary.SearchPage
		if response.Code == http.StatusOK {
			if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
				t.Fatal(err)
			}
		}
		return response.Code, page
	}
	code, page := search("folder_sections=1&group=tags&sort=name")
	if code != http.StatusOK || page.Group != "tags" || len(page.Groups) != 3 ||
		page.Groups[0].Label != "beat" || page.Groups[0].Count != 1 ||
		page.Groups[1].Label != "hiphop" || page.Groups[1].Count != 2 ||
		page.Groups[2].ID != projectlibrary.HeadingNone || page.Groups[2].Count != 1 || page.Total != 3 {
		t.Fatalf("grouped by tags: %d %+v total %d", code, page.Groups, page.Total)
	}
	for _, query := range []string{"group=tags", "folder_sections=1&group=label", "folder_sections=1&group=style"} {
		if code, _ := search(query); code != http.StatusConflict {
			t.Errorf("%s: %d, want 409", query, code)
		}
	}
	(*installed)[0].Enabled = false
	if code, _ := search("folder_sections=1&group=tags"); code != http.StatusConflict {
		t.Fatalf("grouped by turned-off tags: %d", code)
	}
}

func TestLibraryTagGroupsHTTP_AHomeWithoutTagsCannotGroupByThem(t *testing.T) {
	handler, station, _ := tagsHome(t, false)
	response := httptest.NewRecorder()
	handler.SearchAssistantLibrary(response, assistantProgramRequest(http.MethodGet, "/library/projects?folder_sections=1&group=tags", station.ID, ""))
	if response.Code != http.StatusConflict {
		t.Fatalf("group by tags without them: %d %s", response.Code, response.Body)
	}
}
