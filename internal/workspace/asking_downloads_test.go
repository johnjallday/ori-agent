package workspace

import (
	"net/http/httptest"
	"testing"
)

type askingPage struct {
	Entries []struct {
		Path          string `json:"path"`
		Asks          bool   `json:"asks"`
		MoveSelection string `json:"move_selection"`
	} `json:"entries"`
	Reviewed   bool            `json:"reviewed"`
	LastReview *downloadResult `json:"last_review"`
}

func TestAskingDownloadsUsesListedSelectionsAndSendsNothing(t *testing.T) {
	f, chat := downloadsFixture(t)
	f.h.SetOwnDownloads(func(path string) bool { return path == f.root })
	out, _ := proposalCall(t, f, f.h.ListAskingDownloads, "", nil)
	var page askingPage
	decodeAnswer(t, out, &page)
	rows, _ := f.listAt(t)
	for _, e := range page.Entries {
		if e.Asks != rows[e.Path].SuggestFolders || e.Asks && e.MoveSelection == "" {
			t.Fatalf("wrong eligibility for %s", e.Path)
		}
	}
	if len(page.Entries) == 0 || len(chat.all()) != 0 || out.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("expected a local listing only")
	}
	req := httptest.NewRequest("GET", "http://localhost/asking-files", nil)
	req.SetPathValue("workspaceID", f.id)
	req.SetPathValue("dirId", "project")
	req.RemoteAddr = "192.0.2.1:12345"
	remote := httptest.NewRecorder()
	f.h.ListAskingDownloads(remote, req)
	if remote.Code != 403 {
		t.Fatalf("remote %d", remote.Code)
	}
	f.h.linkedDesktop = false
	off, _ := proposalCall(t, f, f.h.ListAskingDownloads, "", nil)
	if off.Code != 403 || f.h.CanSuggestDownloads(f.id, "project") {
		t.Fatal("off-platform action")
	}
}
