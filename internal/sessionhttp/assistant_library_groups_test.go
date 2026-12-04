package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
)

// The Songs dialog asks for its headings on the owner's own read only
// (home-songs-group 1.0): group, heading, time_zone and song.

func TestLibraryGroups_TheOwnersReadGroupsAndAnAgentShapedReadIsRefused(t *testing.T) {
	handler, _, station := columnsHome(t, false)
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
	year := strconv.Itoa(time.Now().UTC().Year())
	code, page := search("folder_sections=1&group=year&time_zone=UTC&sort=name&page_size=2")
	if code != http.StatusOK || page.Group != "year" || len(page.Groups) != 1 || page.Groups[0].ID != year ||
		page.Groups[0].Count != 3 || page.Heading != year || len(page.Rows) != 2 || page.NextCursor == "" {
		t.Fatalf("grouped read: %d %+v", code, page)
	}
	code, next := search("folder_sections=1&group=year&time_zone=UTC&sort=name&page_size=2&heading=" + year + "&cursor=" + page.NextCursor)
	if code != http.StatusOK || len(next.Rows) != 1 || next.Heading != year {
		t.Fatalf("more inside the heading: %d %+v", code, next)
	}
	code, shown := search("folder_sections=1&group=year&time_zone=UTC&sort=name&page_size=1&song=unread")
	if code != http.StatusOK || len(shown.Rows) != 3 || shown.Rows[2].ID != "unread" {
		t.Fatalf("a song to show: %d %+v", code, shown)
	}
	// The fixture's songs sit directly in their linked folder: not in a folder.
	code, folders := search("folder_sections=1&group=folder&sort=name")
	if code != http.StatusOK || folders.Group != "folder" || len(folders.Groups) != 1 ||
		folders.Groups[0].ID != projectlibrary.HeadingNone || folders.Groups[0].Count != 3 || len(folders.Rows) != 3 {
		t.Fatalf("folder headings: %d %+v", code, folders)
	}
	for _, query := range []string{
		"group=year",                        // not the owner's own read
		"folder_sections=1&heading=" + year, // a heading needs a grouping
		"folder_sections=1&group=style",
		"folder_sections=1&group=year&time_zone=..%2Fetc",
		"folder_sections=1&group=year&heading=" + year + "&cursor=" + page.NextCursor + "&time_zone=Asia%2FTokyo",
	} {
		if code, _ := search(query); code != http.StatusConflict {
			t.Errorf("%s: %d, want 409", query, code)
		}
	}
	if code, _ := search("folder_sections=1&group=year&group=year"); code != http.StatusBadRequest {
		t.Errorf("a repeated parameter: %d, want 400", code)
	}
}
