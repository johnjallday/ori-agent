package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/johnjallday/ori-agent/internal/workspace"
)

// The title is the server's own words, shown before the page reads Desktop.
func TestHQCleanupTitleStatesTheSavedScreenshotWait(t *testing.T) {
	f := newWorkspaceReaderFixture(t)
	desk := filepath.Join(os.Getenv("HOME"), "Desktop") // fixture owns HOME
	if err := os.MkdirAll(desk, 0750); err != nil {
		t.Fatal(err)
	}
	const link = "desk"
	if err := f.builder.workspaceStore.Update(f.project.ID, func(ws *workspace.Workspace) error {
		return ws.AddDirectoryReference(workspace.DirectoryReference{ID: link, Name: "Desktop", Path: desk})
	}); err != nil {
		t.Fatal(err)
	}
	title := func() string {
		t.Helper()
		ws, err := f.builder.workspaceStore.Get(f.project.ID)
		if err != nil {
			t.Fatal(err)
		}
		rows, _ := f.builder.folderReviews(t.Context(), "local", ws, true)
		if len(rows) != 1 {
			t.Fatal(rows)
		}
		return rows[0].Title
	}
	if got := title(); got != "Screenshots older than 30 minutes" {
		t.Fatal(got)
	}
	if runtime.GOOS != "darwin" {
		t.Skip("Desktop choices are saved only on a Mac")
	}
	local := func(method, body string) map[string]any {
		t.Helper()
		r := httptest.NewRequest(method, "http://localhost/api/workspaces/"+f.project.ID+"/directories/"+link+"/desktop", strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:5678"
		r.Header.Set("Origin", "http://localhost")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, r)
		var answer map[string]any
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &answer) != nil {
			t.Fatal(w.Code, w.Body)
		}
		return answer
	}
	view := local(http.MethodGet, "")
	local(http.MethodPost, mustJSON(t, map[string]any{"action": "preference", "revision": view["revision"], "items": []any{}, "minutes": 1440}))
	if got := title(); got != "Screenshots older than 1 day" {
		t.Fatal(got)
	}
}
