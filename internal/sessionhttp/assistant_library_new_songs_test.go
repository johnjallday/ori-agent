package sessionhttp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/projectlibrary"
	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The lead brings up tagging (lead-brings-up-tags): the summary behind the
// lead's suggestions list, the map badge and the Action Center card counts the
// last scan's new songs that still have no tags, and a round asked for with
// first=new puts them first.

// withNewSongs stands in for a scan that created ids on the three-song Home.
func withNewSongs(t *testing.T, handler *Handler, station *workspace.Workspace, ids ...string) {
	t.Helper()
	state := station.GetAssistantProgramState()
	scope := projectlibrary.Scope{OwnerUserID: station.OwnerUserID, HomeID: station.ID,
		ProviderID: state.Key.PluginID, ProgramID: state.Key.ProgramID}
	doc, err := handler.assistantLibraryStore().Read(scope)
	if err != nil {
		t.Fatal(err)
	}
	doc.Digest = &projectlibrary.LibraryDigest{ScanID: "listed", RootID: "songs", ScannedAt: *doc.Scans[0].FinishedAt,
		Coverage: "complete", Projects: len(doc.Entries), New: len(ids)}
	doc.NewSongs = &projectlibrary.NewSongs{ScanID: "listed", Entries: ids}
	doc.Revision++
	encoded, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err := handler.workspaceTaskStore.Update(station.ID, func(home *workspace.Workspace) error {
		state := home.GetAssistantProgramState()
		state.ProjectLibrary = encoded
		home.SetAssistantProgramState(state)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func librarySummaryOf(t *testing.T, handler *Handler, homeID string) (projectlibrary.LibrarySummary, string) {
	t.Helper()
	response := httptest.NewRecorder()
	handler.GetAssistantLibrarySummary(response, assistantProgramRequest(http.MethodGet, "/library/summary", homeID, ""))
	var summary projectlibrary.LibrarySummary
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &summary) != nil {
		t.Fatalf("summary: %d %s", response.Code, response.Body)
	}
	return summary, response.Body.String()
}

func TestLibraryNewSongsHTTP_CountedOnTheSummaryAndFirstInTheRound(t *testing.T) {
	handler, station, installed := tagsHome(t, true)
	if summary, _ := librarySummaryOf(t, handler, station.ID); summary.NewUntagged != 0 {
		t.Fatalf("no scan created a song: %d", summary.NewUntagged)
	}
	withNewSongs(t, handler, station, "fast", "unread")
	summary, body := librarySummaryOf(t, handler, station.ID)
	if summary.NewUntagged != 2 || !strings.Contains(body, `"route":"/workspaces/`) {
		t.Fatalf("two new songs with no tags: %s", body)
	}
	// Counts only: no song's ID, name or path rides on the summary.
	if strings.Contains(body, `"fast"`) || strings.Contains(body, `"unread"`) || strings.Contains(body, "new_songs") {
		t.Fatalf("the summary names a new song: %s", body)
	}
	// The Action Center's card comes for them alone.
	card, ok := libraryCard(station, summary)
	if !ok || card.NewUntagged != 2 || card.Activatable != 0 || card.ReadyProposals != 0 {
		t.Fatalf("card: %+v %v", card, ok)
	}

	// first=new: the new songs, and only they, make the first batch.
	code, round, raw := tagRound(t, handler, station.ID, "?time_zone=UTC&sitting=new&first=new")
	if code != http.StatusOK || round.Batch == nil || round.Left != 3 || len(round.Batch.Rows) != 2 ||
		round.Batch.Rows[0].ID != "fast" || round.Batch.Rows[1].ID != "unread" {
		t.Fatalf("new songs first: %d %s", code, raw)
	}
	if _, plain, raw := tagRound(t, handler, station.ID, "?time_zone=UTC&sitting=new"); plain.Batch == nil || len(plain.Batch.Rows) != 3 {
		t.Fatalf("an ordinary round is unchanged: %s", raw)
	}
	for _, query := range []string{"?first=old", "?first=", "?first=new&first=new"} {
		if code, _, _ := tagRound(t, handler, station.ID, query); code != http.StatusBadRequest {
			t.Fatalf("%s: %d", query, code)
		}
	}

	// Tagged or passed, a new song leaves the count; the song list's own count
	// still holds the passed one.
	if code, body := tagsBulk(t, handler, station.ID,
		`{"entries":[{"entry_id":"fast","if_fields_revision":0,"tags":{"id":"tags","add":["beat"]}},`+
			`{"entry_id":"unread","if_fields_revision":0,"pass":true}],"idempotency_key":"new-songs-press"}`); code != http.StatusOK {
		t.Fatalf("press: %d %s", code, body)
	}
	if summary, body := librarySummaryOf(t, handler, station.ID); summary.NewUntagged != 0 || strings.Contains(body, "new_untagged") {
		t.Fatalf("after the press: %s", body)
	}
	if _, ok := libraryCard(station, projectlibrary.LibrarySummary{}); ok {
		t.Fatal("a card with nothing to do")
	}
	if page := tagsList(t, handler, station.ID); page.Untagged != 2 {
		t.Fatalf("the list's count: %d", page.Untagged)
	}

	// The package turned off: no count, no line, no badge.
	withNewSongs(t, handler, station, "slow")
	if summary, _ := librarySummaryOf(t, handler, station.ID); summary.NewUntagged != 1 {
		t.Fatalf("a newer scan's song: %d", summary.NewUntagged)
	}
	(*installed)[0].Enabled = false
	if summary, _ := librarySummaryOf(t, handler, station.ID); summary.NewUntagged != 0 {
		t.Fatalf("turned off: %d", summary.NewUntagged)
	}
}

// A Base whose package declares no tags field: no count, whatever the scan kept.
func TestLibraryNewSongsHTTP_NoTagsFieldNoCount(t *testing.T) {
	handler, station, _ := tagsHome(t, false)
	withNewSongs(t, handler, station, "fast")
	if summary, body := librarySummaryOf(t, handler, station.ID); summary.NewUntagged != 0 || strings.Contains(body, "new_untagged") {
		t.Fatalf("no tags field: %s", body)
	}
}
