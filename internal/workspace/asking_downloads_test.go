package workspace

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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

func TestInboxReadersRequireFixedAppsAndListedVersions(t *testing.T) {
	f, chat := downloadsFixture(t)
	f.h.SetOwnDownloads(func(path string) bool { return path == f.root })
	t.Setenv("ORI_NO_DESKTOP_OPEN", "0")
	for _, name := range []string{"Brief.pdf", "Program.dmg", "Draft.docx", "Track.wav", "Code.sh"} {
		if err := os.WriteFile(filepath.Join(f.root, name), []byte("original"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	out, _ := proposalCall(t, f, f.h.ListAskingDownloads, "", nil)
	var page struct {
		Entries []struct {
			Path string
			linkedActions
		}
	}
	decodeAnswer(t, out, &page)
	rows := make(map[string]linkedActions)
	for _, e := range page.Entries {
		rows[e.Path] = e.linkedActions
	}
	for name, reader := range map[string]string{"Brief.pdf": "Preview", "Draft.docx": "TextEdit", "Track.wav": "QuickTime Player", "Code.sh": "TextEdit"} {
		if rows[name].Selection == "" || rows[name].OpenLabel != "Open in "+reader {
			t.Errorf("wrong reader for %s", name)
		}
	}
	pdf := rows["Brief.pdf"]
	if pdf.PreviewSelection == "" || rows["Program.dmg"].Selection != "" || rows["Song.rpp"].Selection != "" {
		t.Fatal("unsafe Inbox actions")
	}
	if err := os.WriteFile(filepath.Join(f.root, "Brief.pdf"), []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	for action, handler := range map[string]http.HandlerFunc{pdf.Selection: f.h.OpenLinkedFile, pdf.PreviewSelection: f.h.PreviewLinkedFile} {
		res, _ := proposalCall(t, f, handler, "", map[string]string{"path": "Brief.pdf", "selection": action})
		if res.Code != 409 || len(chat.all()) != 0 {
			t.Fatalf("stale reader: %d", res.Code)
		}
	}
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
